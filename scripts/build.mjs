// Bundles every script entry point with esbuild and writes dist/index.json (format 1).
import { build } from "esbuild";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");
const API_LEVEL = 1;

function fail(message) {
  console.error(`build: ${message}`);
  process.exit(1);
}

// Entry points: src/engines/<name>/index.ts -> engines/<name>.js, src/sites/<name>.ts -> sites/<name>.js
const entries = []; // { input, path }
const enginesDir = join(root, "src/engines");
if (existsSync(enginesDir)) {
  for (const d of readdirSync(enginesDir, { withFileTypes: true })) {
    const input = join(enginesDir, d.name, "index.ts");
    if (d.isDirectory() && existsSync(input)) entries.push({ input, path: `engines/${d.name}.js` });
  }
}
const sitesDir = join(root, "src/sites");
if (existsSync(sitesDir)) {
  for (const f of readdirSync(sitesDir, { withFileTypes: true })) {
    if (f.isFile() && f.name.endsWith(".ts") && !f.name.endsWith(".d.ts")) {
      entries.push({ input: join(sitesDir, f.name), path: `sites/${f.name.slice(0, -3)}.js` });
    }
  }
}
entries.sort((a, b) => a.path.localeCompare(b.path));
if (entries.length === 0) fail("no entry points found");

rmSync(dist, { recursive: true, force: true });
mkdirSync(join(dist, "scripts"), { recursive: true });

const scripts = {};
for (const { input, path } of entries) {
  const outfile = join(dist, "scripts", path);
  await build({
    entryPoints: [input],
    outfile,
    bundle: true,
    format: "esm",
    target: "es2020",
    platform: "neutral",
    external: ["hondana"],
    minify: false,
    sourcemap: false,
    legalComments: "none",
    logLevel: "warning",
  });
  const sha256 = createHash("sha256").update(readFileSync(outfile)).digest("hex");
  scripts[path] = { sha256, apiLevel: API_LEVEL };
}

// Catalogue checks.
// Catalogue: every catalog/*.json is an array of entries; together they form the index's list.
const catalogDir = join(root, "catalog");
const catalog = [];
for (const f of readdirSync(catalogDir).filter((n) => n.endsWith(".json")).sort()) {
  const part = JSON.parse(readFileSync(join(catalogDir, f), "utf8"));
  if (!Array.isArray(part)) fail(`catalog/${f} must be an array`);
  catalog.push(...part);
}
catalog.sort((a, b) => String(a?.id).localeCompare(String(b?.id)));
const seen = new Set();
for (const entry of catalog) {
  if (typeof entry?.id !== "string" || entry.id === "") fail("catalog entry without an id");
  if (seen.has(entry.id)) fail(`duplicate source id "${entry.id}"`);
  seen.add(entry.id);
  if (entry.script !== undefined && !(entry.script in scripts)) {
    fail(`source "${entry.id}" references script "${entry.script}", which was not built (have: ${Object.keys(scripts).join(", ")})`);
  }
}

const generated = new Date().toISOString().replace(/\.\d+Z$/, "Z");
const index = { format: 1, generated, minApiLevel: API_LEVEL, scripts, sources: catalog };
writeFileSync(join(dist, "index.json"), JSON.stringify(index, null, 2) + "\n");
console.log(`built ${entries.length} script(s), ${catalog.length} source(s) -> dist/index.json (${generated})`);
