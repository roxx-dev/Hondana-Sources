# Hondana-Sources

TypeScript site scripts for [Hondana](../Hondana). Each script is bundled to one ES2020 module,
listed in a signed `dist/index.json`, downloaded by the apps and run in Hondana's embedded QuickJS
engine against the host module `"hondana"`. Contract: `types/hondana.d.ts` (a copy of Hondana's
`docs/source-api.d.ts`; refresh with `npm run sync-types`). Runtime rules and the index format:
Hondana `docs/SOURCES-RUNTIME.md`.

```
types/hondana.d.ts            host API types
src/lib/                      shared helpers, bundled into each script (keep parity-sensitive logic in the host's text/dates)
src/engines/<engine>/index.ts engine scripts -> dist/scripts/engines/<engine>.js; settings come from ctx.params
src/sites/<id>.ts             hand-written sites -> dist/scripts/sites/<id>.js
catalog/sources.json          index entries (no hashes)
scripts/build.mjs             bundles, hashes, writes dist/index.json
```

## Commands

```bash
npm install
npm run typecheck
npm run build        # -> dist/
```

## Add a site that uses an existing engine

Add an entry to `catalog/sources.json`:

```json
{ "id": "my-site", "title": "My Site", "domain": "my-site.example", "locale": "en",
  "nsfw": false, "status": "live", "engine": "guya", "script": "engines/guya.js",
  "params": { } }
```

`params` is optional and reaches the script as `ctx.params`; engines document the keys they read.
The id must be unique and, for a site already built into Hondana, equal to the built-in id.

## Add a new engine

Create `src/engines/<name>/index.ts` with `export default defineSource(ctx => ({ ... }))` and point
catalogue entries at `"script": "engines/<name>.js"`, `"engine": "<name>"`.

## Add a hand-written site

Create `src/sites/<id>.ts` (same default export) and add an entry with `"engine": "site"`,
`"script": "sites/<id>.js"`. Scripts never set `id`/`source`; creation must not do network I/O.

## Publish

The apps read the index from GitHub Pages: `https://roxx-dev.github.io/Hondana-Sources/`
(`index.json`, `index.json.sig`, `scripts/...`), served from the `gh-pages` branch. From a clean,
pushed `main`:

```bash
npm run publish-index
```

It typechecks, builds, signs with the local key (`~/.config/hondana/index-signing.key`, which never
leaves this machine), verifies, and pushes exactly `dist/` to `gh-pages`. Pages updates within a
minute or two; apps pick the new index up at their next refresh. The hondana CLI comes from
`$HONDANA`, `../Hondana/target/release/hondana` or `PATH`.

## Runtime testing

```bash
hondana check <id> --index dist --unsigned
```

`--unsigned` exists only in the CLI and skips the signature check on a local build.
