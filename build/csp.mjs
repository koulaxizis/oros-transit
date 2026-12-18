// Keeps web/index.html's CSP script hash in step with its inline script.
//   node build/csp.mjs          rewrite the hash
//   node build/csp.mjs --check  exit 1 when it is out of date
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

export const PAGE = join(dirname(fileURLToPath(import.meta.url)), "..", "web", "index.html");

export function wantHash(html) {
  const m = /<script>([\s\S]*?)<\/script>/.exec(html);
  return "sha256-" + createHash("sha256").update(m[1]).digest("base64");
}
export function haveHash(html) {
  const m = /script-src '([^']+)'/.exec(html);
  return m && m[1];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const html = readFileSync(PAGE, "utf8"), want = wantHash(html);
  if (process.argv.includes("--check")) {
    if (haveHash(html) !== want) { console.error("CSP hash out of date: run node build/csp.mjs"); process.exit(1); }
  } else writeFileSync(PAGE, html.replace(/script-src '[^']+'/, "script-src '" + want + "'"));
}
