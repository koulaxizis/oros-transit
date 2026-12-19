// Nightly build: every enabled feed in feeds.json -> site/packs/<id>.<hash>.json
// and site/manifest.json. A feed that fails keeps its previous pack from the
// live site, marked stale, so one bad night never empties orOS's packs.
//
//   node build/main.mjs [--out site] [--only id] [--dir id=folder] [--today YYYYMMDD]
//
// --dir builds a feed from a local GTFS folder (tests, local checks).
import { mkdirSync, writeFileSync, readFileSync, rmSync, copyFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { buildPack, FORMAT } from "./pack.mjs";
import { resolve, download, findGtfs, sha256File } from "./fetch.mjs";
import { parseYmd } from "./calendar.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SITE = process.env.PACKS_SITE || "https://koulaxizis.github.io/oros-transit/";

function args(argv) {
  const o = { out: join(ROOT, "site"), only: null, dirs: {}, today: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--out") o.out = argv[++i];
    else if (a === "--only") o.only = argv[++i];
    else if (a === "--today") o.today = parseYmd(argv[++i]);
    else if (a === "--dir") { const [k, v] = argv[++i].split("="); o.dirs[k] = v; }
  }
  if (o.today == null) { const n = new Date(); o.today = Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate()); }
  return o;
}

async function previous(id) {
  try {
    const m = await (await fetch(SITE + "manifest.json", { signal: AbortSignal.timeout(30000) })).json();
    const e = (m.packs || []).find((p) => p.id === id);
    if (!e) return null;
    const res = await fetch(SITE + e.url, { signal: AbortSignal.timeout(120000) });
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (createHash("sha256").update(buf).digest("hex") !== e.sha256) return null;
    return { entry: e, buf };
  } catch { return null; }
}

export async function run(o) {
  const feeds = JSON.parse(readFileSync(join(ROOT, "feeds.json"), "utf8")).feeds;
  mkdirSync(join(o.out, "packs"), { recursive: true });
  const work = join(o.out, "..", ".work");
  const entries = [], log = [];
  let failed = 0;
  for (const f of feeds) {
    if (o.only && f.id !== o.only) continue;
    if (f.enabled === false && !o.dirs[f.id]) { log.push(f.id + ": off (" + (f.why || "disabled") + ")"); continue; }
    try {
      let dir = o.dirs[f.id], src = { url: "", modified: "", page: "", sha256: "" };
      if (!dir) {
        rmSync(join(work, f.id), { recursive: true, force: true });
        mkdirSync(join(work, f.id), { recursive: true });
        const tries = [f.source, f.fallback].filter(Boolean);
        let lastErr = null;
        for (const s of tries) {
          try {
            const r = await resolve(s);
            const file = join(work, f.id, "src" + (/\.rar$/i.test(r.url) ? ".rar" : ".zip"));
            const d = await download(r.url, file);
            dir = findGtfs(file, join(work, f.id));
            src = { url: r.url, page: r.page, modified: r.modified || d.lastModified, sha256: sha256File(file) };
            break;
          } catch (e) { lastErr = e; log.push(f.id + ": source failed: " + e.message); }
        }
        if (!dir) throw lastErr || new Error("no source");
      }
      const { pack, info } = await buildPack(dir, { id: f.id, today: o.today });
      const body = Buffer.from(JSON.stringify(pack));
      const sha = createHash("sha256").update(body).digest("hex");
      const url = "packs/" + f.id + "." + sha.slice(0, 12) + ".json";
      writeFileSync(join(o.out, url), body);
      entries.push({
        id: f.id, area: f.area, name: f.name, url, bytes: body.length, sha256: sha,
        format: FORMAT, built: new Date().toISOString(), stale: false,
        d0: pack.d0, days: pack.days, valid: pack.valid,
        estimate: { filled: info.filled, extended: info.extended, days: info.estDays },
        counts: { stops: info.stops, routes: info.routes, patterns: info.patterns, trips: info.trips },
        modes: info.modes,
        source: src, licence: f.licence,
      });
      log.push(f.id + ": ok, " + info.stops + " stops, " + info.trips + " trips, official " + pack.valid.from + "-" + pack.valid.to +
        ", window from " + pack.d0 + ": " + info.estDays + " estimated days (" + info.filled + " filled, " + info.extended + " extended), " +
        info.emptyDays + " days without trips" + (info.warn.length ? "; " + info.warn.join("; ") : ""));
    } catch (e) {
      failed++;
      const prev = o.dirs[f.id] ? null : await previous(f.id);
      if (prev) {
        writeFileSync(join(o.out, prev.entry.url), prev.buf);
        entries.push({ ...prev.entry, stale: true, error: String(e.message).slice(0, 300) });
        log.push(f.id + ": FAILED, kept the previous pack: " + e.message);
      } else log.push(f.id + ": FAILED, no previous pack: " + e.message);
    }
  }
  const manifest = {
    format: FORMAT,
    built: new Date().toISOString(),
    areas: {
      athens: { en: "Athens", el: "Αθήνα", de: "Athen" },
      thessaloniki: { en: "Thessaloniki", el: "Θεσσαλονίκη", de: "Thessaloniki" },
      greece: { en: "Greece", el: "Ελλάδα", de: "Griechenland" },
    },
    packs: entries,
  };
  writeFileSync(join(o.out, "manifest.json"), JSON.stringify(manifest, null, 1));
  const page = join(ROOT, "web", "index.html");
  if (existsSync(page)) copyFileSync(page, join(o.out, "index.html"));
  writeFileSync(join(o.out, ".nojekyll"), "");
  return { manifest, log, failed };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const o = args(process.argv.slice(2));
  const { manifest, log, failed } = await run(o);
  for (const l of log) console.log(l);
  // Fail the job only when nothing at all could be published.
  if (!manifest.packs.length) { console.error("no packs"); process.exit(1); }
  if (failed) console.log("::warning::" + failed + " feed(s) failed; see the log");
}
