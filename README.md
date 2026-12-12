# Hondana-Sources

TypeScript scripts that read manga sites, plus the signed index that lists them. The repository
holds 66 scripts for 129 sources: 18 shared engines, each serving several sites, and 48 scripts
written for one site each. `npm run build` bundles every script into one ES2020 module and writes
`dist/index.json`, the index of sources. The published copy is served from the `gh-pages` branch
through GitHub Pages, as `index.json`, `index.json.sig` and `scripts/`.

## Requirements

| For | You need |
|---|---|
| Quick start (typecheck, build) | Node.js (an LTS release) and npm. |
| `npm run record`, `npm test`, `npm run publish-index` | The runtime's command-line tool. Set `HONDANA` to its path, or put `hondana` on `PATH`. See [Hondana](#hondana) for how to build it. |
| `npm run publish-index` | Also `git` with push rights to `origin`, a clean checkout whose `HEAD` is `origin/main`, and the signing key at `~/.config/hondana/index-signing.key`. See [Publishing](#publishing). |

## Quick start

```bash
npm ci
npm run typecheck   # tsc --noEmit
npm run build       # writes dist/
```

`npm run build` prints the number of scripts and sources it wrote. It fails when two catalogue
entries share an `id`, or when an entry names a script that was not built.

## Layout

| Path | What it holds |
|---|---|
| `src/engines/<engine>/index.ts` | Engine scripts. One script serves every site that uses the engine; per-site settings come from the catalogue entry's `params`. Built to `engines/<engine>.js`. |
| `src/sites/<id>.ts` | Single-site scripts. Built to `sites/<id>.js`. |
| `src/lib/` | Shared helpers, bundled into each script that imports them. |
| `catalog/*.json` | The index's source entries. Each file is an array; the build merges all of them. |
| `types/hondana.d.ts` | The types of the host module `"hondana"` that scripts import. |
| `scripts/build.mjs` | Bundles the scripts, hashes them, checks the catalogue, writes `dist/index.json`. |
| `scripts/fixtures.mjs` | The record and replay tests behind `npm run record` and `npm test`. |
| `scripts/publish.sh` | Signs and publishes `dist/` behind `npm run publish-index`. |
| `.github/workflows/` | `test.yml` and `record.yml`, described under [Testing](#testing). |
| `SOURCE-TESTING.md` | The hand-test tracker for a phone. |
| `docs/` | Guides: [writing-sources.md](docs/writing-sources.md) and [catalogue.md](docs/catalogue.md). |

## Adding a source

- A site that runs an existing engine needs only a catalogue entry.
- A site that needs its own code needs `src/sites/<id>.ts` and an entry with `"engine": "site"`.
- A new engine is `src/engines/<name>/index.ts` and entries that point at it.

[docs/writing-sources.md](docs/writing-sources.md) covers the script: a worked example, ids, errors
and the shared helpers. [docs/catalogue.md](docs/catalogue.md) covers every catalogue field and the
`params` each engine reads. Run `npm run typecheck && npm run build` before you commit.

## Testing

### Replay tests

A replay test runs one source offline against a recorded copy of its network traffic and compares
the result with the output of the run that made the recording. Replay never touches the network;
only `record` does. The script is `scripts/fixtures.mjs`; it needs the runtime CLI.

A fixture is the directory `<id>/` holding `recording/` (the CLI's recording of every response) and
`expected.json` (the CLI's `snapshot` output from that run). `snapshot` is a fixed tour of one
source: its info, filters, a list page, a search, the details of the first title and the pages of a
middle chapter.

Fixtures live in a private repository, not in this one. By default the scripts use `fixtures/` in
the checkout, which git ignores; set `FIXTURES_DIR` to use another directory (the workflows
check the private repository out into `fixtures/`).

```bash
npm run record -- [ids…] [flags]   # live requests; saves fixtures
npm test -- [ids…] [flags]         # offline replay; compares with expected.json
```

With no ids, both commands cover every source in the catalogue. Both build `dist/` first.

| Command | Flag | Meaning |
|---|---|---|
| both | `--no-build` | Use the existing `dist/`; fail if it is missing. |
| `record` | `--tor` | Retry a source through Tor (`socks5h://127.0.0.1:9050`) when the plain network fails. Starts Tor with `brew services` on macOS or `systemctl` elsewhere, and stops it afterwards if it started it. |
| `record` | `--proxy URL` | The same retry through the proxy at `URL`. Conflicts with `--tor`. `HONDANA_PROXY` in the environment does the same. |
| `record` | `--pause MS` | Wait between sources (default 2000). |
| `record` | `--strict` | Exit 1 if any source failed. By default a run fails only when nothing was recorded. |
| `test` | `--update` | Rewrite `expected.json` where the replay differs, instead of failing. |

Other environment variables: `HONDANA` (the CLI), `FIXTURES_DIR`, `TOR_NEWNYM_CMD` (how to get a
fresh Tor circuit; the default restarts the service) and `CI`.

How `record` works. It records on the plain network first. Only a source whose list step fails or
times out is retried through the proxy, and only when you gave `--tor` or `--proxy`. It keeps a
recording only if an offline replay of it reproduces the same output byte for byte. A proxied
recording is marked in two places: the run summary says "recorded via proxy", and the recording's
`manifest.json` has `"proxy": true`. A source whose later steps errored is reported as partial.

How `test` works. It replays each fixture and exits 1 if any output differs from `expected.json`.
Locally it prints a short diff of what changed. Under `CI` it prints only the source id and the
top-level keys that differ, so public logs never carry scraped content. Fixtures with no catalogue
entry are reported as orphans, and catalogue sources with no fixture are listed.

After a change that should alter a source's output (the script changed, or the site did and you
re-recorded), run `npm test -- <id> --update`, read the changed `expected.json`, and commit it to
the fixtures repository.

### GitHub workflows

Both run on standard GitHub-hosted runners, which are free for public repositories, and build the
runtime CLI from its private repository. Both need two repository secrets:

| Secret | Grants |
|---|---|
| `HONDANA_READ_TOKEN` | Read access to the runtime's repository, to build its CLI. |
| `FIXTURES_TOKEN` | Read and write access to the fixtures repository. |

The repositories are named in the `repository:` lines of the two workflow files. The fixtures
repository needs at least one commit, or its checkout fails.

| Workflow | Runs | Does |
|---|---|---|
| `test.yml` | On push to `main`, on pull requests and by hand | `npm ci`, `npm run typecheck`, `npm run build`, then `npm test -- --no-build`. Without the secrets (a pull request from a fork) only typecheck and build run, and the replay is skipped with a notice. |
| `record.yml` | By hand only (Actions > record > Run workflow) | Records fixtures and pushes them to the fixtures repository. Inputs: `ids` (space-separated; empty means every source) and `tor` (default on; installs Tor and retries unreachable sources through it). Its job summary lists source ids and statuses only. |

### Testing on a phone

[SOURCE-TESTING.md](SOURCE-TESTING.md) tracks a hand test of every source in an app on a physical
phone. Replay tests catch a script that changed; only the phone test shows that a source works on
the live site, with its browser checks and image hosts.

## Publishing

Publishing is local only:

```bash
npm run publish-index
```

`scripts/publish.sh` stops unless the CLI is found, the working tree is clean and `HEAD` equals
`origin/main`, so every published index matches a commit. It then runs typecheck and build, signs
`dist/index.json` with the CLI (`index sign dist`), verifies the result (`index verify dist`) and
pushes exactly `dist/`, plus an empty `.nojekyll` file, as one commit to `gh-pages`. Pages updates
within a minute or two. It prints "nothing changed" and stops if the published files already match.

The signing key is an ed25519 secret key at `~/.config/hondana/index-signing.key`. The CLI creates
it with `index keygen`. Its public half is compiled into the runtime, and the runtime accepts an
index only if the signature verifies under one of its trusted keys, so whoever holds the key
controls the code that runs inside every app. That is why the key never leaves the machine: it is
not a GitHub secret, CI never signs, and GitHub only ever sees the signed result.

## Hondana

Hondana is the Rust runtime that runs these scripts. Apps embed it; it is developed in
[its own repository](https://github.com/roxx-dev/Hondana).

- **What it provides.** It downloads the index, checks the ed25519 signature against the keys it
  trusts and each script's sha256, and runs every source in its own QuickJS context. A script gets
  everything it needs from the host module `"hondana"`: HTTP with the app's cookies and browser
  checks, a native HTML parser, text and date helpers, crypto, per-source storage, ZIP archive
  pages, signals to the host (image headers, image fallbacks, cookies) and a sandbox for packed
  scripts.
- **API level.** 1. The build writes it into the index (`minApiLevel`, and `apiLevel` for each
  script), and the runtime skips anything that needs a higher level.
- **The contract.** [types/hondana.d.ts](types/hondana.d.ts) is the whole contract between a script
  and the runtime. When the API level changes, replace that file.
- **The CLI.** Build it from the runtime's repository with `cargo build -p hondana-cli --release`;
  the binary is `target/release/hondana`. Point `HONDANA` at it, as the tests and the publish
  script expect.

Run one built script from a terminal with the global flags `--index` (the index directory) and
`--unsigned` (accept an index nobody signed, as a local build is):

```bash
npm run build
"$HONDANA" --index dist --unsigned sources              # one line per source
"$HONDANA" --index dist --unsigned check <id>           # list, details, pages of the first title
```

`"$HONDANA" --help` lists the other commands (`list`, `details`, `pages`, `tags`, `sample`, `audit`,
`snapshot` and `index`). [docs/writing-sources.md](docs/writing-sources.md#debugging-one-source)
shows how to use them while you work on a script.

## License

GPL-3.0-or-later; see [LICENSE](LICENSE).

Contains work derived from [KotatsuApp/kotatsu-parsers](https://github.com/KotatsuApp/kotatsu-parsers)
(GPL-3.0).
