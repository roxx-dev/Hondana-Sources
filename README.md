# Hondana-Sources

Manga source scripts in TypeScript. Each script is bundled into one ES2020 module and listed in a
signed source index (`index.json` + `index.json.sig`) published on GitHub Pages.

## Hondana

These scripts run inside [Hondana](https://github.com/roxx-dev/Hondana), a Rust manga-source
runtime that apps embed. Hondana downloads the index, checks its ed25519 signature against the keys
it trusts and each script's sha256, then runs every script in its own QuickJS context. Scripts get
everything from the host module `"hondana"`: HTTP with the app's cookies and browser checks, a
native HTML parser, text and date helpers, crypto, and signals to the host (image headers, image
fallbacks, cookies). Its types are in `types/hondana.d.ts` (source API level 1), the whole contract
between a script and the runtime; replace the file when the API level changes. Hondana's `hondana`
CLI signs and verifies indexes and runs a source end to end (`hondana check`).

```
types/hondana.d.ts            the "hondana" host module: records, http, html, text, dates, crypto…
src/lib/                      shared helpers, bundled into each script that imports them
src/engines/<engine>/index.ts engine scripts -> scripts/engines/<engine>.js; per-site settings come from ctx.params
src/sites/<id>.ts             single-site scripts -> scripts/sites/<id>.js
catalog/*.json                the index's source entries, one file per engine or group (hashes are added by the build)
scripts/build.mjs             bundles, hashes, writes dist/index.json
scripts/publish.sh            builds, signs, verifies and publishes dist/ to the gh-pages branch
```

## Commands

```bash
npm install
npm run typecheck
npm run build        # -> dist/
```

## Add a site that uses an existing engine

Add an entry to the engine's file in `catalog/` (any `catalog/*.json` works; the build merges them):

```json
{ "id": "my-site", "title": "My Site", "domain": "my-site.example", "locale": "en",
  "nsfw": false, "status": "live", "engine": "guya", "kind": "Guya API",
  "script": "engines/guya.js", "params": { } }
```

- `id`: unique and permanent (apps store it with the user's library).
- `status`: `live`, `challenge` (the site shows a browser check first) or `blocked`.
- `kind`: the short line apps show under the source's name.
- `params`: optional; reaches the script as `ctx.params`. Engines document the keys they read.

Every entry needs a `script` and a `kind`; the runtime skips an entry without them. To drop a
source, delete its entry.

## Add a new engine

Create `src/engines/<name>/index.ts` with `export default defineSource(ctx => ({ ... }))` and point
catalogue entries at `"script": "engines/<name>.js"`, `"engine": "<name>"`.

## Add a single-site script

Create `src/sites/<id>.ts` (same default export) and add an entry with `"engine": "site"`,
`"script": "sites/<id>.js"`. Scripts never set `id`/`source`, and creating a source must not do
network I/O: do that in the first call that needs it.

## Publish

Apps read the index from `https://roxx-dev.github.io/Hondana-Sources/` (`index.json`,
`index.json.sig`, `scripts/...`), served from the `gh-pages` branch. From a clean, pushed `main`:

```bash
npm run publish-index
```

It typechecks, builds, signs with the local key (`~/.config/hondana/index-signing.key`, which never
leaves this machine), verifies, and pushes exactly `dist/` to `gh-pages`. Pages updates within a
minute or two; apps pick the new index up at their next refresh. The CLI comes from `$HONDANA`,
else `hondana` on `PATH`.

## Testing

`SOURCE-TESTING.md` tracks a hand test of every source on a phone.

### A script from the command line

```bash
hondana check <id> --index dist --unsigned
```

`--unsigned` skips the signature check, for a local build that isn't signed yet.

### Replay tests

`npm run record -- [ids…] [--tor|--proxy URL]` keeps live responses of each source under `fixtures/` (gitignored; the
shared set lives in the private Hondana-Fixtures repo), and `npm test -- [ids…] [--update]` replays them offline against
`dist/` and compares with the recorded output. Both need the CLI (`$HONDANA`, else `hondana` on `PATH`); CI runs `npm test`.
