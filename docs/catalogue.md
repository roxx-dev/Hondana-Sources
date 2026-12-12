# The catalogue and the engines

The catalogue lists the sources. Each entry names a script and gives the settings that script needs.
This page is the reference for the entry fields, the `status` values and the `params` that each
engine reads. For writing the scripts themselves, see [writing-sources.md](writing-sources.md).

## Fields

`catalog/*.json` holds the entries. Each file is a JSON array, and any file name works: the build
reads every `*.json` file in the directory, joins the arrays, sorts the entries by `id` and writes
them to `dist/index.json`. The build computes the script hashes itself, so an entry never carries
one.

```json
{ "id": "my-site", "title": "My Site", "domain": "my-site.example", "locale": "en",
  "nsfw": false, "status": "live", "engine": "guya", "kind": "Guya API",
  "script": "engines/guya.js", "params": {} }
```

| Field | Required | Type and allowed values |
|---|---|---|
| `id` | yes | A non-empty string, unique across all files (the build fails on a duplicate). Lower-case and hyphenated, matching `[a-z0-9][a-z0-9._-]*`. It is stored with users' libraries and **never changes**; see [ids](writing-sources.md#ids-and-permanence). |
| `title` | yes | The name an app shows. |
| `domain` | yes | The site's domain, with no scheme: `my-site.example`. A host can override it per source when a site moves. |
| `locale` | no, default `"en"` | The language of the content, such as `"en"`. Every entry in this repository is `"en"`. |
| `nsfw` | no, default `false` | `true` when the content is adult. It is the default `isNsfw` of the source's titles. |
| `status` | no, default `"live"` | `"live"`, `"challenge"` or `"blocked"`; see [status](#status). |
| `engine` | no, default `"site"` | The family of the script: the name of a directory in `src/engines/`, or `"site"` for a script written for one site. Reported as the source's engine. Set it explicitly, as every entry here does. |
| `kind` | yes | A short line apps show under the source's name, saying how the source reads its site. |
| `script` | yes | The script's path under `scripts/` in `dist/`: `engines/<engine>.js` or `sites/<name>.js`. The build fails if no script of that path was built. |
| `params` | no, default `{}` | An object handed to the script as `ctx.params`. Only the engines in the [table below](#engines) read keys from it; most single-site scripts get none. |

The index format defines no other fields. The runtime skips, and reports, an entry that has no
`script` or no `kind`.

`kind` is free text, but the existing entries follow a pattern: `<Engine> engine` or `<Engine> API`
for an engine's sites (`Madara engine`, `Guya API`), and for a single-site script `web scraper`,
`JSON API`, `GraphQL API` or `official platform`. A few add a note after a middle dot: `JSON API ·
reading check`, `JSON API · reads on site`, `JSON API · archives`. [SOURCE-TESTING.md](../SOURCE-TESTING.md)
copies the `kind` into its table.

### Add, change and remove an entry

- **A site on an existing engine:** add an entry to a file in `catalog/`, with the engine's name in
  `engine`, `engines/<engine>.js` in `script`, and the `params` that site needs.
- **A single-site script:** write `src/sites/<name>.ts`, then add an entry with `"engine": "site"`
  and `"script": "sites/<name>.js"`.
- **A new engine:** write `src/engines/<name>/index.ts`. Entries point at `engines/<name>.js`.
- **Moving a site to a new domain:** change `domain` and keep the `id`.
- **Dropping a source:** delete its entry. The script stays if other entries still use it.

Run `npm run typecheck && npm run build` after any change. Add the source to the right table in
[SOURCE-TESTING.md](../SOURCE-TESTING.md) so it gets tested on a phone, and update the counts in its two headings.

## Status

`status` is a starting hint, taken from a past check of how the site answers a plain client. An app
decides at runtime and may behave differently.

| Value | Meaning |
|---|---|
| `live` | The site answered normally when it was last checked. |
| `challenge` | The site shows a browser check first, so a plain HTTP client cannot get through. An app can run the check in a browser view. |
| `blocked` | The site could not be reached with a normal answer from the networks it was checked on (a block, an error or a site that is down). |

The command-line tool has no browser, so `challenge` sources fail there as they would for any plain
client. Counts at the time of writing: 92 `live`, 21 `challenge`, 16 `blocked`.

## Engines

An engine is a script in `src/engines/<engine>/index.ts` that serves every site on one platform.
A site's settings reach it as `ctx.params`; every key below is optional unless noted, and a missing
or wrongly typed key falls back to its default. The table gives the number of entries that use each
engine at the time of writing.

| Engine | Entries | Platform | `params` keys it reads |
|---|---|---|---|
| `ezmanhwa` | 2 | EZmanhwa, one JSON API. | `apiBase` |
| `foolslide` | 3 | The FoolSlide reader. | `paginated` |
| `gallery_adults` | 0 | Gallery sites where each gallery is one chapter with numbered page URLs. No entry uses it now; `hentai-nexus` shares its logic through `src/lib/gallery.ts`. | `selectGallery`, `selectGalleryLink`, `selectGalleryTitle`, `selectTitle`, `selectTag`, `selectAuthor`, `selectTotalPage`, `pageSize` |
| `guya` | 3 | The Guya reader; one call returns the whole catalogue. | none |
| `heancms` | 1 | HeanCMS, a JSON API on `api.<domain>`. | none |
| `iken` | 5 | A Next.js reader with a JSON API on `api.<domain>`. | none |
| `keyoapp` | 1 | Keyoapp; the catalogue is one page filtered in the script. | none |
| `liliana` | 1 | Liliana sites. | none |
| `madara` | 43 | The WordPress "wp-manga" theme. | See [Madara](#madara). |
| `manga18` | 2 | The Manga18 theme; pages ship as base64 URLs in a script. | none |
| `manga18fx` | 4 | The custom theme of MangaDass, MangaDNA, Manga18Fx and Manhwa18.cc. | `mangaDir`, `genreDir`, `listPath`, `sorts`, `popularPath`, `completed`, `rawPath`; see [Manga18Fx](#manga18fx). |
| `mangabox` | 2 | The redesigned Mangakakalot and Natomanga engine. | none |
| `mangadventure` | 2 | MangAdventure, a JSON API. | none |
| `mangagoku` | 2 | The rebuilt Next.js platform of Mangakakalot and Manganato. | none |
| `mangak` | 2 | The Next.js platform behind MangaK and ToonTop. | none |
| `mangareader` | 5 | The MangaReader (Themesia) theme. | `pageSize`, `listUrl`, `datePattern`, `selectChapter` |
| `mmrcms` | 1 | My Manga Reader CMS. | none |
| `pornhwa` | 2 | A static site that exists on two domains. | `seriesPath`, `pageSize`, `listPath`, `pageStyle`, `genreBrowse`, `typeBrowse` |

### `ezmanhwa`

| Key | Type, default | Meaning |
|---|---|---|
| `apiBase` | string, `https://api.<domain>/api/v1` | The API root, for a site whose API is on another host. `<domain>` is the entry's domain. |

### `foolslide`

| Key | Type, default | Meaning |
|---|---|---|
| `paginated` | boolean, `true` | Set `false` on a small install that serves page 1 again as page 2. |

### `gallery_adults`

| Key | Type, default | Meaning |
|---|---|---|
| `selectGallery` | string, `.thumb` | CSS selector of one gallery card in a list. |
| `selectGalleryLink` | string, `.inner_thumb a` | The link inside a card. |
| `selectGalleryTitle` | string, `h2` | The title inside a card. |
| `selectTitle` | string, `h1.title` | The title on a gallery page. |
| `selectTag` | string, `div.tags:contains(Tags:) .tag_list` | The tag links on a gallery page. |
| `selectAuthor` | string, `ul.artists a.tag_btn` | The artist links on a gallery page. |
| `selectTotalPage` | string, `.total_pages, .num-pages, .tp` | The element that holds the page count. |
| `pageSize` | positive number, `30` | Galleries per list page. |

### `madara`

| Key | Type, default | Meaning |
|---|---|---|
| `pageSize` | number, `12` | Titles per list page. |
| `dateFormat` | string, `MMMM d, yyyy` | The ICU pattern of the chapter dates. |
| `tagPrefix` | string, `manga-genre/` | The path prefix of genre pages: `/<tagPrefix><genre>/`. |
| `listUrl` | string, `manga/` | The path of the full listing, with no leading slash. |
| `stylePage` | string, `?style=list` | The query appended to a chapter's URL so the reader shows every image at once. |
| `selectPage` | string, `div.page-break` | CSS selector of one image block in a chapter. |
| `selectBodyPage` | string, `div.main-col-inner div.reading-content` | CSS selector of the element that holds the images. |
| `selectDesc` | string, a built-in list | CSS selector of the description. |
| `selectGenre` | string, `div.genres-content a` | CSS selector of the genre links on a title page. |
| `postReq` | boolean, `false` | Fetch a title's chapters with a POST to `admin-ajax.php` first, then fall back to `/ajax/chapters/`. |
| `withoutAjax` | boolean, `false` | List and search through the site's own pages instead of `admin-ajax.php`. Turns off tag exclusion. |
| `plainListing` | boolean, `false` | Titles are listed through one genre page or through search, and no other filter is offered. |
| `mbkTheme` | boolean, `false` | The `mbk` child theme: token search, genres only on genre pages, and only the newest-updates order. |
| `mirrorHosts` | array of strings, `[]` | Image hosts that serve the same files. When an image fails on one, the others are tried. |
| `variant` | `"dex"` or `"zin"`, none | Selects the two sites with their own routes: `"dex"` is madaradex.org, `"zin"` is zinmanga.net. Any other value is ignored. |

### `manga18fx`

The seven keys describe one site's layout. Every entry sets all of them except `popularPath`.

| Key | Type | Meaning |
|---|---|---|
| `mangaDir` | string | The path segment of title pages: `manga` or `webtoon`. |
| `genreDir` | string | The path segment of genre pages. |
| `listPath` | string | The full catalogue; `"/"` where the home page is the latest listing. |
| `sorts` | array of sort order keys | The orders that work without a genre. |
| `popularPath` | string, optional | A separate popular listing, used for `POPULARITY` with no other filter. |
| `completed` | boolean | The site has a `/completed` listing. |
| `rawPath` | string | The raw, untranslated listing, offered as a pseudo-genre. |

### `mangareader`

| Key | Type, default | Meaning |
|---|---|---|
| `pageSize` | number, `20` | Titles per list page. |
| `listUrl` | string, `/manga` | The path of the listing. |
| `datePattern` | string, `MMMM d, yyyy` | The ICU pattern of the chapter dates. |
| `selectChapter` | string, `#chapterlist > ul > li` | CSS selector of a chapter row. |

### `pornhwa`

| Key | Type, default | Meaning |
|---|---|---|
| `seriesPath` | string, `/read/` | The path prefix of title pages; the other site uses `/manhwa/`. |
| `pageSize` | number, `40` | Titles per list page. |
| `listPath` | string, `/lists` | The path of the listing; the other site uses `/manhwa-list`. |
| `pageStyle` | `"path"` or `"query"`, `"path"` | `"path"` pages as `<list>/<n>`, `"query"` as `?page=<n>`. |
| `genreBrowse` | boolean, `false` | Offer `/genre/<id>` listings. |
| `typeBrowse` | boolean, `false` | Offer `/type/manhwa/` and `/type/manga/` listings and those content types. |
