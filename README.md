# orOS transit packs

Every night a GitHub Action downloads the official open GTFS timetables for
Greek public transport, checks and repairs them, and publishes compact
**transit packs** on GitHub Pages:

**https://koulaxizis.github.io/oros-transit/** (`manifest.json` lists the packs)

[orOS](https://useoros.online) Maps downloads the packs a person chooses, so
stop boards, lines and (later) routes work without internet, and live data
(OASA arrivals, Transitous) is merged on top when there is a connection.
Free, no accounts, no tracking: the site is static files.

## Feeds

| pack | source | licence |
|---|---|---|
| `athens-bus`: buses and trolleys (OSY) | [data.gov.gr](https://data.gov.gr/dataset/dromologia-odikon-sygkoinonion-leoforeia-trolei) | CC BY 4.0, OASA / OSY |
| `athens-rail`: metro, ISAP, tram (STASY) | [data.gov.gr](https://data.gov.gr/dataset/dromologia-statheron-sygkoinonion-metro-isap-tram), fallback [gtfs.sorunome.de](https://gtfs.sorunome.de/) | CC BY 4.0, OASA / STASY |
| `thessaloniki-bus`: city buses (OASTH) | [data.gov.gr](https://data.gov.gr/dataset/dedomena-astikon-sygkoinonion-p-e-thessalonikis) | CC BY 4.0, OSETH |
| `thessaloniki-metro` (off) | gtfs.sorunome.de | not stated yet |
| `hellenic-train`, Proastiakos (off) | jbb.ghsq.de | not stated yet |

A feed whose licence is not stated is not republished; orOS keeps those
services through [Transitous](https://transitous.org) until it is. The data
stays under its source's licence; the packs credit each source in
`manifest.json`, and orOS shows the credit.

Intercity buses (KTEL) and ferries publish no open timetables.

## How a pack is made

1. Find the newest ZIP or RAR in the data.gov.gr dataset (CKAN API) and
   unpack it, archives inside archives included, to the folder with `stops.txt`.
2. Check it: required files, stops inside Greece, times that move forward.
3. Repair the calendar: OASA leaves Mondays and Tuesdays empty and publishes
   late, so empty days borrow another week's same weekday and days after the
   end repeat the last real week. Both are **marked as estimates**.
4. Group trips into patterns and time profiles (one start time per trip).
5. Write `packs/<id>.<hash>.json` and `manifest.json`.

A feed that fails keeps last night's pack, marked `stale`, so one bad night
never empties orOS. The format is in [FORMAT.md](FORMAT.md).

## Run it

Node 22 or newer, `unzip`, and `unar` for RAR files. No npm packages.

```sh
npm test                                     # tests with a small OASA-like feed
node build/main.mjs                          # all feeds -> site/
node build/main.mjs --only athens-rail       # one feed
node build/main.mjs --dir athens-bus=./gtfs  # from a local GTFS folder
node build/csp.mjs                           # after editing web/index.html's script
```

The Action (`.github/workflows/packs.yml`) runs at 04:17 Athens time, on
demand, and on every push to `main`; pull requests run the tests only.
Pages must be set to **GitHub Actions** as its source (Settings › Pages).

Code: MIT. Designed with <3 by Christos Koulaxizis (koulaxizis.gr). Assisted by Lumo. Audited by Claude.
