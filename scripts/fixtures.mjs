// Offline regression fixtures for the source scripts.
//
//   npm run record -- [ids…] [--proxy URL] [--tor] [--no-build] [--pause MS] [--strict]
//   npm test       -- [ids…] [--update] [--no-build]
//
// A fixture is <root>/<id>/recording/ (the CLI's --record dir) plus <root>/<id>/expected.json (the
// `snapshot` output of the run that made the recording). `test` replays every recording against the
// current dist/ and compares with expected.json; replay never touches the network.
//
// Env: FIXTURES_DIR (default fixtures/), HONDANA (CLI path, else `hondana` on PATH), HONDANA_PROXY
// (proxy for the retry step of `record`), TOR_NEWNYM_CMD (how to get a new Tor circuit), CI.
import { spawnSync } from "node:child_process";
import {
  appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  renameSync, rmSync, writeFileSync,
} from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(repo, "dist");
const fixturesRoot = resolve(repo, process.env.FIXTURES_DIR || "fixtures");
const cli = process.env.HONDANA || "hondana";
const TOR_URL = "socks5h://127.0.0.1:9050";
const IS_CI = !["", "0", "false"].includes((process.env.CI ?? "").toLowerCase());
const ID_RE = /^[a-z0-9][a-z0-9._-]*$/;

const RECORD_TIMEOUT_MS = 5 * 60_000;
const REPLAY_TIMEOUT_MS = 2 * 60_000;

function die(message, code = 2) {
  console.error(`fixtures: ${message}`);
  process.exit(code);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- arguments ----------------------------------------------------------------------------------

const [command, ...rest] = process.argv.slice(2);
if (command !== "record" && command !== "test") die("usage: fixtures.mjs record|test [ids…] [flags]");

const opts = { ids: [], build: true, proxy: undefined, tor: false, update: false, pause: 2000, strict: false };
for (let i = 0; i < rest.length; i++) {
  let a = rest[i];
  let inline;
  const eq = a.startsWith("--") ? a.indexOf("=") : -1;
  if (eq > 0) { inline = a.slice(eq + 1); a = a.slice(0, eq); }
  const value = () => {
    const v = inline ?? rest[++i];
    if (v === undefined || v === "") die(`${a} needs a value`);
    return v;
  };
  if (a === "--no-build") opts.build = false;
  else if (a === "--proxy" && command === "record") opts.proxy = value();
  else if (a === "--tor" && command === "record") opts.tor = true;
  else if (a === "--pause" && command === "record") opts.pause = Number(value());
  else if (a === "--strict" && command === "record") opts.strict = true;
  else if (a === "--update" && command === "test") opts.update = true;
  else if (a.startsWith("-")) die(`unknown option for ${command}: ${a}`);
  else opts.ids.push(a);
}
if (!Number.isFinite(opts.pause) || opts.pause < 0) die("--pause must be a number of milliseconds");
if (opts.tor && opts.proxy) die("--tor and --proxy conflict: pick one");
for (const id of opts.ids) if (!ID_RE.test(id)) die(`bad source id "${id}"`);

// ---- setup shared by both commands ---------------------------------------------------------------

if (spawnSync(cli, ["--help"], { stdio: "ignore" }).error) {
  die(`no hondana CLI (put it on PATH or set HONDANA; tried "${cli}")`);
}

if (opts.build) {
  const b = spawnSync(process.execPath, [join(repo, "scripts/build.mjs")], { stdio: "inherit", cwd: repo });
  if (b.status !== 0) die("build failed", 1);
} else if (!existsSync(join(dist, "index.json"))) {
  die("dist/ is missing: build first (drop --no-build)");
}

function catalogueIds() {
  const dir = join(repo, "catalog");
  const ids = [];
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".json")).sort()) {
    for (const e of JSON.parse(readFileSync(join(dir, f), "utf8"))) ids.push(e.id);
  }
  return ids.sort();
}
const catalogue = catalogueIds();
for (const id of opts.ids) if (!catalogue.includes(id)) die(`"${id}" is not in the catalogue`);

// The CLI reads HONDANA_PROXY itself; keep it out so plain runs are plain and replay doesn't conflict.
const cliEnv = { ...process.env };
delete cliEnv.HONDANA_PROXY;

/** Runs `hondana snapshot <id>`. Returns { code: number | "timeout" | "spawn", stdout, stderr }. */
function snapshot(id, { record, replay, proxy }) {
  const args = ["--index", dist, "--unsigned"];
  if (proxy) args.push("--proxy", proxy);
  if (record) args.push("--record", record);
  if (replay) args.push("--replay", replay);
  args.push("snapshot", id);
  const r = spawnSync(cli, args, {
    env: cliEnv,
    cwd: repo,
    encoding: "buffer",
    maxBuffer: 1 << 28,
    timeout: record ? RECORD_TIMEOUT_MS : REPLAY_TIMEOUT_MS,
  });
  let code = r.status;
  if (r.error) code = r.error.code === "ETIMEDOUT" ? "timeout" : "spawn";
  else if (code === null) code = `signal ${r.signal}`;
  return { code, stdout: r.stdout ?? Buffer.alloc(0), stderr: r.stderr ?? Buffer.alloc(0) };
}

function parse(buf) {
  try { return JSON.parse(buf.toString("utf8")); } catch { return undefined; }
}

/** Top-level snapshot keys whose values differ between two outputs (or "(not JSON)" / "(formatting)"). */
function differingKeys(a, b) {
  const ja = parse(a), jb = parse(b);
  if (ja === undefined || jb === undefined || typeof ja !== "object" || typeof jb !== "object") return ["(not JSON)"];
  const keys = [...new Set([...Object.keys(ja), ...Object.keys(jb)])].sort();
  const out = keys.filter((k) => JSON.stringify(ja[k]) !== JSON.stringify(jb[k]));
  return out.length ? out : ["(formatting only)"];
}

/** A few differing lines per changed key; local use only (it prints scraped content). */
function shortDiff(expected, actual, maxLines = 3, maxKeys = 4) {
  const ja = parse(expected), jb = parse(actual);
  const lines = [];
  const keys = differingKeys(expected, actual);
  for (const k of keys.slice(0, maxKeys)) {
    if (!ja || !jb || k.startsWith("(")) continue;
    const A = JSON.stringify(ja[k], null, 2)?.split("\n") ?? [];
    const B = JSON.stringify(jb[k], null, 2)?.split("\n") ?? [];
    let s = 0;
    while (s < A.length && s < B.length && A[s] === B[s]) s++;
    let ea = A.length, eb = B.length;
    while (ea > s && eb > s && A[ea - 1] === B[eb - 1]) { ea--; eb--; }
    const clip = (l) => (l.length > 140 ? `${l.slice(0, 137)}...` : l);
    lines.push(`    ${k}:`);
    for (const l of A.slice(s, Math.min(ea, s + maxLines))) lines.push(`      - ${clip(l)}`);
    for (const l of B.slice(s, Math.min(eb, s + maxLines))) lines.push(`      + ${clip(l)}`);
    const more = Math.max(ea - s, eb - s) - maxLines;
    if (more > 0) lines.push(`      … ${more} more line(s)`);
  }
  if (keys.length > maxKeys) lines.push(`    … ${keys.length - maxKeys} more key(s)`);
  return lines.join("\n");
}

function listError(buf) {
  const j = parse(buf);
  const e = j?.list?.error;
  if (e === undefined) return "";
  const s = typeof e === "string" ? e : JSON.stringify(e);
  return s.length > 200 ? `${s.slice(0, 197)}...` : s;
}

/** Steps (other than list) whose result is an error. */
function erroredSteps(buf) {
  const j = parse(buf);
  if (!j || typeof j !== "object") return [];
  return Object.keys(j).filter((k) => k !== "list" && j[k] && typeof j[k] === "object" && "error" in j[k]).sort();
}

function fixtureIds() {
  if (!existsSync(fixturesRoot)) return [];
  return readdirSync(fixturesRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith(".") && existsSync(join(fixturesRoot, d.name, "recording")))
    .map((d) => d.name)
    .sort();
}

// ---- record -------------------------------------------------------------------------------------

/** Tor: started lazily, stopped at the end only if we started it. */
const tor = {
  startedByUs: false,
  open: () => new Promise((res) => {
    const s = net.connect({ host: "127.0.0.1", port: 9050 });
    s.once("connect", () => { s.destroy(); res(true); });
    s.once("error", () => res(false));
    s.setTimeout(2000, () => { s.destroy(); res(false); });
  }),
  // Port open means the daemon runs; a request through it means circuits work.
  working() {
    const r = spawnSync("curl", ["-sS", "--max-time", "60", "-x", TOR_URL, "https://check.torproject.org/api/ip"], { encoding: "utf8" });
    return r.status === 0 && /"IsTor"\s*:\s*true/.test(r.stdout);
  },
  async waitReady(seconds = 240) {
    const until = Date.now() + seconds * 1000;
    while (Date.now() < until) {
      if ((await this.open()) && this.working()) return true;
      await sleep(3000);
    }
    return (await this.open()) && this.working();
  },
  sh(cmd) {
    return spawnSync("sh", ["-c", cmd], { stdio: IS_CI ? "ignore" : "inherit" }).status === 0;
  },
  startCmd: process.platform === "darwin" ? "brew services start tor" : "sudo systemctl start tor",
  stopCmd: process.platform === "darwin" ? "brew services stop tor" : "sudo systemctl stop tor",
  restartCmd: process.platform === "darwin" ? "brew services restart tor" : "sudo systemctl restart tor",
  /** Make sure a working Tor answers on 9050. Starts it locally if it isn't running. */
  async ensure() {
    if (await this.open()) return this.working() || (await this.waitReady(120));
    if (IS_CI) return this.waitReady(120);
    console.log("fixtures: starting Tor");
    if (!this.sh(this.startCmd)) return false;
    this.startedByUs = true;
    return this.waitReady();
  },
  /** A new circuit: $TOR_NEWNYM_CMD, else restart the service. */
  async newCircuit() {
    console.log("fixtures: asking Tor for a new circuit");
    if (!this.sh(process.env.TOR_NEWNYM_CMD || this.restartCmd)) return false;
    await sleep(3000);
    return this.waitReady();
  },
  stop() {
    if (!this.startedByUs) return;
    this.startedByUs = false;
    console.log("fixtures: stopping Tor");
    this.sh(this.stopCmd);
  },
};

/**
 * One recording attempt into a fresh temp dir. Returns { ok, retry, reason, stdout, dir } where dir
 * (kept for the caller to install and remove) holds recording/ on success.
 */
function attempt(id, proxy) {
  const dir = mkdtempSync(join(tmpdir(), "hondana-rec-"));
  const rec = join(dir, "recording");
  const run = snapshot(id, { record: rec, proxy });
  const fail = (reason, retry, detail = "") => {
    rmSync(dir, { recursive: true, force: true });
    return { ok: false, retry, reason, detail };
  };
  if (run.code === 1 || run.code === "timeout") {
    return fail(run.code === 1 ? "list step failed" : "timed out", true, run.code === 1 ? listError(run.stdout) : "");
  }
  if (run.code !== 0) return fail(`cli exit ${run.code}`, false, run.stderr.toString("utf8").trim().split("\n").pop() ?? "");

  // Accept only if an offline replay reproduces the recorded output byte for byte.
  const again = snapshot(id, { replay: rec });
  if (again.code !== 0) return fail("replay of the recording failed", false, `exit ${again.code}`);
  if (!again.stdout.equals(run.stdout)) {
    return fail("non-deterministic replay", false, `differs in: ${differingKeys(run.stdout, again.stdout).join(", ")}`);
  }
  return { ok: true, dir, stdout: run.stdout };
}

function install(id, dir, stdout) {
  mkdirSync(fixturesRoot, { recursive: true });
  const incoming = join(fixturesRoot, `.incoming-${id}`);
  rmSync(incoming, { recursive: true, force: true });
  cpSync(join(dir, "recording"), join(incoming, "recording"), { recursive: true });
  writeFileSync(join(incoming, "expected.json"), stdout);
  rmSync(join(fixturesRoot, id), { recursive: true, force: true });
  renameSync(incoming, join(fixturesRoot, id));
}

async function record() {
  const ids = opts.ids.length ? opts.ids : catalogue;
  const proxy = opts.proxy ?? (opts.tor ? TOR_URL : process.env.HONDANA_PROXY || undefined);
  const viaTor = proxy === TOR_URL;
  const results = []; // { id, status: "plain"|"proxy"|"partial"|"failed", via, steps, reason }
  const cleanup = () => tor.stop();
  for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => { cleanup(); process.exit(130); });

  let torUsable = true;
  try {
    for (const [n, id] of ids.entries()) {
      const started = Date.now();
      let res = attempt(id, undefined);
      let via = "plain";
      // Plain network failed: one retry through the proxy; with Tor, a second one on a new circuit.
      const retries = proxy ? (viaTor ? ["ensure", "newCircuit"] : ["use"]) : [];
      for (const step of retries) {
        if (res.ok || !res.retry) break;
        if (viaTor && torUsable) torUsable = await (step === "ensure" ? tor.ensure() : tor.newCircuit());
        if (!torUsable) { res = { ok: false, retry: false, reason: "tor unavailable", detail: "" }; break; }
        console.log(`[${n + 1}/${ids.length}] ${id}: retrying through the proxy${step === "newCircuit" ? " on a new circuit" : ""}`);
        res = attempt(id, proxy);
        via = "proxy";
      }
      const secs = ((Date.now() - started) / 1000).toFixed(1);
      if (res.ok) {
        install(id, res.dir, res.stdout);
        rmSync(res.dir, { recursive: true, force: true });
        const steps = erroredSteps(res.stdout);
        const status = steps.length ? "partial" : via;
        results.push({ id, status, via, steps });
        console.log(`[${n + 1}/${ids.length}] ${id}: ${steps.length ? `partial (${steps.join(", ")} errored)` : "recorded"}${via === "proxy" ? " via proxy" : ""} (${secs}s)`);
      } else {
        results.push({ id, status: "failed", via, reason: res.reason });
        console.log(`[${n + 1}/${ids.length}] ${id}: FAILED ${res.reason}${via === "proxy" ? " (also via proxy)" : ""}${!IS_CI && res.detail ? ` — ${res.detail}` : ""} (${secs}s)`);
      }
      if (n < ids.length - 1) await sleep(opts.pause);
    }
  } finally {
    cleanup();
  }
  return results;
}

function summarize(results) {
  const by = (s) => results.filter((r) => r.status === s);
  const label = (r) => {
    const route = r.via === "proxy" ? " via proxy" : "";
    if (r.status === "plain") return "recorded on the plain network";
    if (r.status === "proxy") return "recorded via proxy";
    if (r.status === "partial") return `partial${route} (${r.steps.join(", ")} errored)`;
    return `failed: ${r.reason}`;
  };
  const counts = [
    ["Recorded on the plain network", by("plain").length],
    ["Recorded via proxy", by("proxy").length],
    ["Partial (later steps errored)", by("partial").length],
    ["Failed", by("failed").length],
  ];
  const text = ["", "Summary", ...counts.map(([k, v]) => `  ${k}: ${v}`)];
  for (const r of results.filter((x) => x.status !== "plain")) text.push(`  ${r.id}: ${label(r)}`);
  console.log(text.join("\n"));

  const file = process.env.GITHUB_STEP_SUMMARY;
  if (file) {
    const md = ["## Fixture recording", "", ...counts.map(([k, v]) => `- ${k}: **${v}**`), "", "| Source | Status |", "| --- | --- |",
      ...results.map((r) => `| ${r.id} | ${label(r)} |`), ""];
    appendFileSync(file, md.join("\n"));
  }
}

// ---- test ---------------------------------------------------------------------------------------

function test() {
  const have = fixtureIds();
  if (have.length === 0) {
    console.log(`fixtures: no fixtures in ${fixturesRoot}; nothing to replay (record some with npm run record)`);
    return 0;
  }
  const wanted = opts.ids.length ? opts.ids : have;
  const failures = [];
  let passed = 0, updated = 0;

  for (const id of wanted) {
    if (!have.includes(id)) {
      console.log(`  ${id}: no fixture`);
      continue;
    }
    if (!catalogue.includes(id)) {
      console.log(`  ${id}: WARNING fixture for an id that is not in the catalogue any more`);
      continue;
    }
    const dir = join(fixturesRoot, id);
    const run = snapshot(id, { replay: join(dir, "recording") });
    if (run.code !== 0) {
      const err = run.stderr.toString("utf8").trim().split("\n").pop() ?? "";
      console.log(`  ${id}: FAIL replay error (exit ${run.code})${!IS_CI && err ? ` — ${err}` : ""}`);
      failures.push(id);
      continue;
    }
    const expectedFile = join(dir, "expected.json");
    const expected = existsSync(expectedFile) ? readFileSync(expectedFile) : undefined;
    if (expected && run.stdout.equals(expected)) {
      passed++;
      console.log(`  ${id}: ok`);
      continue;
    }
    if (opts.update) {
      writeFileSync(expectedFile, run.stdout);
      updated++;
      console.log(`  ${id}: updated expected.json`);
      continue;
    }
    failures.push(id);
    if (!expected) {
      console.log(`  ${id}: FAIL expected.json is missing`);
    } else if (IS_CI) {
      // Public logs: ids and key names only, never scraped content.
      console.log(`  ${id}: FAIL differs in: ${differingKeys(expected, run.stdout).join(", ")}`);
    } else {
      console.log(`  ${id}: FAIL differs in: ${differingKeys(expected, run.stdout).join(", ")}`);
      const d = shortDiff(expected, run.stdout);
      if (d) console.log(d);
    }
  }

  const nofix = catalogue.filter((id) => !have.includes(id));
  const orphans = have.filter((id) => !catalogue.includes(id));
  console.log(`\nfixtures: ${passed} ok, ${failures.length} failed${updated ? `, ${updated} updated` : ""}`
    + `, ${nofix.length} catalogue source(s) with no fixture${orphans.length ? `, ${orphans.length} fixture(s) not in the catalogue` : ""}`);
  if (!opts.ids.length && nofix.length) console.log(`  no fixture: ${nofix.join(", ")}`);
  if (orphans.length) console.log(`  WARNING orphan fixtures: ${orphans.join(", ")}`);
  if (failures.length) console.log(`  failed: ${failures.join(", ")}`);
  return failures.length ? 1 : 0;
}

// ---- main ---------------------------------------------------------------------------------------

if (command === "test") {
  process.exit(test());
} else {
  const results = await record();
  summarize(results);
  const failed = results.filter((r) => r.status === "failed").length;
  // Failures are normal for dead sources, so a run only fails when nothing was recorded (or with --strict).
  process.exit(failed > 0 && (opts.strict || failed === results.length) ? 1 : 0);
}
