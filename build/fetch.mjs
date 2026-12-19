// Fetch a feed's newest official file and unpack it to a folder that holds
// stops.txt. data.gov.gr datasets are read through their CKAN API; the
// archives there are ZIP or RAR, sometimes one inside the other.
import { createWriteStream, mkdirSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, extname } from "node:path";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const UA = "oros-transit/1 (+https://github.com/koulaxizis/oros-transit)";

async function get(url, opts = {}) {
  const res = await fetch(url, { headers: { "user-agent": UA }, redirect: "follow", signal: AbortSignal.timeout(opts.timeout || 300000) });
  if (!res.ok) throw new Error(url + " answered " + res.status);
  return res;
}

// CKAN package_show -> { url, modified, name } of the newest resource whose
// URL matches `pick` (a RegExp source string), ZIP or RAR.
export function pickResource(pkg, pick) {
  const re = pick ? new RegExp(pick, "i") : null;
  const list = (pkg.resources || [])
    .filter((r) => r.url && /\.(zip|rar)$/i.test(r.url) && (!re || re.test(r.url)))
    .map((r) => ({ url: r.url, name: r.name || "", modified: r.last_modified || r.created || "" }))
    .sort((a, b) => (a.modified < b.modified ? 1 : -1));
  return list[0] || null;
}

export async function resolve(src) {
  if (src.datagov) {
    const api = "https://data.gov.gr/api/3/action/package_show?id=" + encodeURIComponent(src.datagov);
    const body = await (await get(api, { timeout: 60000 })).json();
    if (!body.success) throw new Error("data.gov.gr: no dataset " + src.datagov);
    const r = pickResource(body.result, src.pick);
    if (!r) throw new Error("data.gov.gr: no ZIP/RAR in " + src.datagov);
    return { url: r.url, modified: r.modified, page: "https://data.gov.gr/dataset/" + src.datagov };
  }
  return { url: src.url, modified: "", page: src.page || src.url };
}

export async function download(url, file) {
  const res = await get(url);
  await pipeline(Readable.fromWeb(res.body), createWriteStream(file));
  if (!res.headers.get("last-modified")) return { lastModified: "" };
  return { lastModified: new Date(res.headers.get("last-modified")).toISOString() };
}

export function sha256File(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function kind(file) {
  const b = readFileSync(file).subarray(0, 8);
  if (b[0] === 0x50 && b[1] === 0x4b) return "zip";
  if (b.subarray(0, 4).toString("latin1") === "Rar!") return "rar";
  return extname(file).slice(1).toLowerCase();
}

function unpack(file, dir) {
  mkdirSync(dir, { recursive: true });
  const k = kind(file);
  if (k === "zip") execFileSync("unzip", ["-q", "-o", file, "-d", dir], { stdio: "inherit" });
  else if (k === "rar") execFileSync("unar", ["-q", "-f", "-D", "-o", dir, file], { stdio: "inherit" });
  else throw new Error("not a ZIP or RAR: " + file);
}

function walk(dir, depth = 0) {
  const out = [];
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    const st = statSync(p);
    if (st.isDirectory()) { if (depth < 6) out.push(...walk(p, depth + 1)); }
    else out.push(p);
  }
  return out;
}

// Unpacks `file` into `work`, then any archive found inside, until a folder
// with stops.txt shows up. With several, the one with the biggest
// stop_times.txt wins.
export function findGtfs(file, work) {
  let n = 0;
  const queue = [file];
  while (queue.length && n < 8) {
    const f = queue.shift();
    const dir = join(work, "x" + n++);
    unpack(f, dir);
    const all = walk(dir);
    const found = all.filter((p) => /(^|[\\/])stops\.txt$/i.test(p)).map((p) => p.replace(/[\\/]stops\.txt$/i, ""));
    if (found.length) {
      return found
        .map((d) => ({ d, size: existsSync(join(d, "stop_times.txt")) ? statSync(join(d, "stop_times.txt")).size : 0 }))
        .sort((a, b) => b.size - a.size)[0].d;
    }
    queue.push(...all.filter((p) => /\.(zip|rar)$/i.test(p)));
  }
  throw new Error("no GTFS (stops.txt) inside " + file);
}
