# Writing a source script

How to write or change a script in `src/sites/` or `src/engines/`. For the catalogue entry that
points at a script, and for the settings each engine reads, see [catalogue.md](catalogue.md). The
host module a script imports is typed in [`types/hondana.d.ts`](../types/hondana.d.ts), which is
the whole contract between a script and the runtime.

## The shape of a script

A script is a TypeScript module whose default export is the result of `defineSource`. The build
bundles it, with the `src/lib/` modules it imports, into one ES2020 module. Only `"hondana"` stays
external, because the runtime supplies it.

- `src/sites/<id>.ts` becomes `sites/<id>.js`, the script of one site.
- `src/engines/<engine>/index.ts` becomes `engines/<engine>.js`, one script for every site that
  uses the engine.

`defineSource` takes a factory. The runtime calls it once per source with a context `ctx` and keeps
the result for as long as the source lives. Module-level state lives as long as the source does,
because each source has its own JavaScript context, so a script may remember what it learns.

### The context

| Member | Meaning |
|---|---|
| `ctx.id`, `ctx.title`, `ctx.locale`, `ctx.isNsfw` | The catalogue entry the script was loaded for. |
| `ctx.params` | The entry's `params` object, `{}` when it has none. Typed `Readonly<Record<string, unknown>>`, so check the type of each value you read. Engine scripts read their per-site settings here. |
| `ctx.domain()` | The domain in use now, which can differ from the catalogue after a site move. Call it every time; never cache it. |
| `ctx.baseUrl()` | `https://<domain()>`. |
| `ctx.absoluteUrl(path)` | `path` made absolute on the current domain. Absolute URLs pass through. |

### What a source implements

| Member | Required | Notes |
|---|---|---|
| `sortOrders` | yes | A non-empty array of `SortOrder` keys. Read once, when the source is created. |
| `filterCapabilities` | yes | An object whose members are all optional: `isSearchSupported`, `isSearchWithFiltersSupported`, `isMultipleTagsSupported`, `isTagsExcludeSupported`, `isYearSupported`, `isOriginalLocaleSupported`, `isAuthorSupported`, `availableStates`, `availableContentTypes`. Read once. |
| `listPageSize` | yes | A positive integer. Offsets advance by this number, never by how many titles came back. For a catalogue that arrives in one response use `SINGLE_PAGE_LIST_SIZE`. Read once. |
| `getList(offset, order, filter)` | yes | One page of titles (`MangaInput[]`). `filter` holds `query`, `tags`, `tagsExclude`, `locale`, `states`, `contentTypes`, `year` and `author`. |
| `getDetails(manga)` | yes | The title's full record. The runtime merges what you return onto the title it passed in: a field you return wins, `null` clears a nullable field, and an omitted field keeps its value. Returned `chapters` replace the chapter list and must be **oldest first**. |
| `getPages(chapter)` | yes | The chapter's images as `PageInput[]`. |
| `getPageUrl(page)` | no | Turns a page into its image URL just before it loads. Without it the page's `url` is used. |
| `getFilterOptions()` | no | The tags and other filter choices the source offers. Without it there are none. |

The runtime drops invalid parts of a result and logs a warning instead of failing: an item without
a `url`, a title without a `title`, a tag without an `id` or `title`. Defaults when you omit a
field: `publicUrl` is `url` made absolute on the current domain, `isNsfw` is the source's flag,
`rating` is -1 (unknown), and `number`, `volume` and `uploadDate` are 0. Dates are epoch
milliseconds. `url` may be site-relative or absolute.

## A minimal script

This is a complete single-site script for an imaginary JSON API. It lists and searches titles, reads
a title's chapters and returns a chapter's images. It reads one optional setting from `ctx.params`.

```ts
import { defineSource, errors, http, type ChapterInput, type MangaInput } from "hondana";
import { arrOf, get, idKey, intOf, nonEmptyStr, objects, strOf } from "../lib/json";
import { queryText } from "../lib/text";
import { urlEncode } from "../lib/url";

export default defineSource((ctx) => {
  // Creating the source does no network I/O: read settings, define helpers, return the object.
  const pageSize = typeof ctx.params.pageSize === "number" ? ctx.params.pageSize : 20;
  const api = (path: string) => http.getJson(`https://${ctx.domain()}/api${path}`);

  function toManga(row: unknown): MangaInput | null {
    const slug = nonEmptyStr(row, "slug");
    const title = nonEmptyStr(row, "title");
    if (slug === undefined || title === undefined) return null;
    return {
      id: idKey(intOf(row, "id")), // the site's own number, when it gives one
      url: `/series/${slug}`, // site-relative, so a domain move keeps the id
      title,
      coverUrl: strOf(row, "cover") ?? null,
    };
  }

  return {
    sortOrders: ["UPDATED", "ALPHABETICAL"],
    filterCapabilities: { isSearchSupported: true },
    listPageSize: pageSize,

    async getList(offset, order, filter) {
      const page = Math.floor(offset / pageSize) + 1;
      const query = queryText(filter);
      const sort = order === "ALPHABETICAL" ? "title" : "updated";
      const search = query === undefined ? "" : `&q=${urlEncode(query)}`;
      const root = await api(`/series?page=${page}&per=${pageSize}&sort=${sort}${search}`);
      return objects(get(root, "items")).flatMap((row) => toManga(row) ?? []);
    },

    async getDetails(manga) {
      const root = await api(manga.url);
      const chapters: ChapterInput[] = objects(get(root, "chapters")).map((c) => ({
        url: `${manga.url}/${strOf(c, "slug") ?? ""}`,
        name: strOf(c, "name") ?? "Chapter",
        number: intOf(c, "number") ?? 0,
      }));
      return {
        url: manga.url,
        title: manga.title,
        description: strOf(root, "summary") ?? null,
        chapters: chapters.reverse(), // this site lists newest first; the runtime wants oldest first
      };
    },

    async getPages(chapter) {
      const root = await api(chapter.url);
      const urls = arrOf(root, "images").filter((u): u is string => typeof u === "string");
      if (urls.length === 0) throw errors.parse(`No images for ${chapter.url}`);
      return urls.map((url) => ({ url }));
    },
  };
});
```

To ship it, save it as `src/sites/<id>.ts` and add a catalogue entry with `"engine": "site"` and
`"script": "sites/<id>.js"` (see [catalogue.md](catalogue.md#fields)). Then run `npm run typecheck`
and `npm run build`, and [debug it](#debugging-one-source). Engines follow the same pattern with
`ctx.params` doing more work; the larger scripts in `src/sites/` show real parsing with `html` and
`http`.

## Ids and permanence

Apps store libraries, history and downloads under ids. An id that changes orphans that data, so
three kinds of id are permanent.

**The catalogue `id`.** A source's `id` in `catalog/*.json` never changes, once the source has been
published. Renaming one makes a new source and orphans the old one. Use a lower-case hyphenated
name (the fixture tests require `[a-z0-9][a-z0-9._-]*`). The file name of a site script is only a
convention: six sources use another name, such as `manga-town`, whose script is `sites/mangatown.js`.

**The id of a title, chapter or page.** A script returns no ids by default. The runtime derives
each record's id from its `url` with a stable string hash, so a record's `url` must also never
change for the same record. Keep URLs free of tokens, timestamps and anything else that varies.
Prefer a site-relative path to an absolute URL, so the id survives a domain move.

**`IdKey`.** When a URL carries parts that change, or the site has its own ids, set `id` on the
`MangaInput`, `ChapterInput` or `PageInput` you return:

| `id` is | The record's id is |
|---|---|
| a string | The same hash, taken of that string instead of the `url`. |
| a number | The number itself. It must be a non-negative safe integer; anything else (negative, fractional or another type) fails the call with a parse error that names the field. |
| omitted | The hash of the `url`. |

Rules for keys:

- A key must never change for the same record. Adding a key to a record that had none, or changing
  one, changes its id, so decide once.
- `idKey(n)` in [`src/lib/json.ts`](../src/lib/json.ts) turns a number a site gave into a valid key,
  or `undefined` (the id then falls back to the URL) when it is absent, negative or not a safe
  integer. The sample script above uses it. `flame-comics.ts` does the same for chapters, and
  `chikari.ts` uses a string key (`<series path>/<number>`).
- In `getDetails`, the title keeps the id it was given: an `id` you return on the title itself is
  ignored. Each returned chapter takes its own id.
- Sort order keys, manga states and content types are persisted too: never rename them.

## No network on create

Creating a source is synchronous. The runtime evaluates the module, calls the factory and waits
for the result. The factory may return a promise, but it must not wait on `http`, `siteCheck` or
any other host call, because a host call made during creation fails it. A source that needs to
fetch something first does it in the first call that needs it: `getList`, `getDetails`,
`getPages` or `getPageUrl`. It may keep what it learns in a module variable, such as "this host's AJAX endpoint is off".

`sortOrders`, `filterCapabilities` and `listPageSize` are read once after creation, so they cannot
depend on a fetch either. Read `ctx.params` and compute them from that.

## Errors

Throw an error to fail a call with a specific meaning. `errors` comes from `"hondana"`:

| Call | When |
|---|---|
| `errors.notFound(url)` | The title or chapter is gone. Pass the absolute URL, such as `manga.publicUrl`. |
| `errors.parse(reason)` | The page or response is not in the shape the script expects. This is also what an unexpected thrown value becomes. |
| `errors.authRequired()` | The site needs a login. |
| `errors.unsupported(operation)` | The source cannot do this, for example a chapter locked behind coins. Say what is unsupported. |
| `errors.pagesUnavailable(reason)` | The site still lists the chapter but its pages are gone. `reason` is shown to the user. |
| `errors.textChapter(paragraphs)` | The chapter is prose, not images. |
| `errors.readOnWebsite(url)` | The site serves pages only to its own reader. |
| `errors.httpStatus(error)` | Not thrown: returns the HTTP status of an error that `http.*` threw, or `null`. |

What else to know:

- Errors thrown by `http.*` (HTTP status, network, firewall, browser check) keep their kind when
  they propagate, so let them go unless you can recover. Catch one to try something else, for
  example `if (errors.httpStatus(e) === 404)`. `errorKind(e)` in
  [`src/lib/errors.ts`](../src/lib/errors.ts) returns the kind as a string such as
  `"firewallBlocked"`.
- Any other thrown value becomes a parse failure carrying its message and the first lines of its
  stack, so a bug in a script shows up as a parse error, not a crash.
- A chapter with no images is a parse error, "No images for <chapter url>".
  `requirePages(urls, chapterUrl, domain)` in [`src/lib/chapters.ts`](../src/lib/chapters.ts) builds
  the pages from a list of image URLs, removes duplicates and throws that error when the list is
  empty.
- `chapterParagraphs(root)` extracts the paragraphs of a prose chapter for `errors.textChapter`. It
  returns `undefined` when there are fewer than 200 characters, which means the chapter failed to
  load rather than being prose.

## Shared helpers

`src/lib/` holds the helpers that sources share. They are bundled into each script that imports
them, so a script pays only for what it uses. Many are ports of helpers from the original Rust
sources and keep their exact behaviour (strict number parsing, sorted-key JSON, Unicode-aware
trimming) because stored data depends on it. Read the doc comment on a function before relying on
an edge case. The main ones:

| Module | Main functions |
|---|---|
| `async` | `chunked(tasks, limit)` runs tasks `limit` at a time and returns results in order, throwing the first error. `settleChunked` does the same but returns every outcome. `settleAll`, `joinAll` and `join2` wait on promises already started. `unwrap` reads a settled result. `PAGE_FETCH_LIMIT` (4) is the usual `limit` for paged lists. `AsyncMutex` runs one holder at a time. |
| `chapters` | `chaptersOldestFirst(rows, label, number)` turns rows listed newest first into numbered chapters, oldest first. `requirePages(urls, chapterUrl, domain)` builds pages or throws. `noImages(chapterUrl, domain)` is that error. `chapterParagraphs(root)` reads a prose chapter. |
| `codec` | `strictBase64Decode(s)` decodes padded base64 only. `utf8DecodeStrict(bytes)` returns `null` on invalid UTF-8. |
| `dates` | `parseRelativeWith(input, style)` reads "3 days ago", "a day ago" or "5 h" with a per-site `RelativeStyle`. `ago(unit, n)` is `n` units before now. `startOfToday()`. `parseRfc2822(input)`. (The `dates` object of `"hondana"` has `parse`, `parseIso` and `parseChapterDate`.) |
| `dom` | `textOpt(el)`, `ownTextOpt(el)` and `attrOpt(el, name)` return `undefined` for a missing or empty value. `tag(id, title)` builds a `Tag`. `linkTags(links)` turns genre links into tags. `fetchDoc(url, headers?)` fetches and parses a page with its URL as the base. |
| `errors` | `errorKind(e)`: the kind string the runtime attached to an error. |
| `gallery` | `galleryAdults(ctx, cfg, pageSize)`, the list, details and pages logic of gallery sites, with `DEFAULT_GALLERY_CONFIG`, `cleanTitle(raw)` and `pageCount(label)`. |
| `json` | Missing-safe reads of parsed JSON: `isObject`, `get(v, key)`, `at(v, path)`, `strOf`, `nonEmptyStr`, `trimmedStr`, `numOf`, `intOf`, `boolOf`, `arrOf`, `objects(v)`, `strings(v)`. `idKey(n)` makes an `IdKey` from a number. `sortedJson(value)` and `parseJsonBytes(bytes)`. |
| `text` | `queryText(filter)` is the trimmed search text or `undefined`. `trimSpaces`, `nonEmpty`, `trimNonEmpty`, `spaced`. `uniqueBy(items, key)`. `cmp(a, b)` is a sort comparator. `capitalized`, `capitalizeFirst`, `asciiLower`. `replaceAll`, `afterLast`, `sliceBetween`, `balancedSlice`, `removeOrdinalSuffixes`, `charCount`. `formatNumber`, `formatNumberF64`. Strict parsers: `parseF32`, `parseF64`, `parseInt32`, `parseInt64`, `parseUsize`. |
| `url` | `urlEncode(s)` and `queryItemEncode(s)` encode. `percentDecodeStrict(s)`. `toAbsoluteUrl(path, host)`, `hostOf(url)`, `pathOf(url)`, `linkParts(link)`, `urlPath(link)`, `pathIfAbsolute(url)`. `slugAfter(href, prefix)`, `seriesSlugIn(url)`, `seriesChapterSlugs(url)`. |

For HTML, JSON over HTTP, dates, crypto, cookies and the rest of what the runtime provides, use
the host module's own API in [`types/hondana.d.ts`](../types/hondana.d.ts): `http`, `html`, `text`,
`dates`, `crypto`, `storage`, `cookies`, `siteCheck`, `signals`, `archive`, `sandbox` and `log`.

## Debugging one source

You need the runtime CLI (see the README's [requirements](../README.md#requirements)). `HONDANA`
holds its path. Build first, because the CLI runs the built scripts in `dist/`:

```bash
npm run build
"$HONDANA" --index dist --unsigned check <id>
```

`--index dist` runs the sources of the index in `dist/`, and `--unsigned` accepts it without a
signature, which a local build never has. The script hashes are still checked, so rebuild after
every edit. `<id>` is the catalogue `id`.

`check` makes one request at a time: it lists the first page, opens the first title, then prints the
chapter count, the newest chapter, the page count and the first page URL. It fails on an empty list
or a title with no chapters. `--query TEXT` searches instead of using the default order.

`snapshot` runs a fixed tour of the source and prints it as JSON, with each step's result or error:
the entry's info, capabilities and filters, a list page, a search, the first title's details, the
pages of a middle chapter and the first page's image URL.

```bash
"$HONDANA" --index dist --unsigned snapshot <id>
```

It exits 1 when the list step fails (the JSON is still printed). `snapshot` is what the replay tests
store; see [Testing](../README.md#testing).

The other commands run one step at a time, for narrowing a problem down:

| Command | Does |
|---|---|
| `list <id>` | A catalogue page. Flags: `--offset N`, `--order KEY`, `--query TEXT`, `--tag ID`, `--exclude ID`, `--filter JSON`. |
| `details <id> <url>` | A title's details and chapters, from its `url`. |
| `pages <id> <url>` | A chapter's page URLs, from its `url`. |
| `page-url <id> <url>` | The image URL a reader would load for one page. |
| `tags <id>` | The filter options. |

Add `-v` to print every request, host signal and log line to stderr, which is the fastest way to see
what a script asked for.

The CLI has no browser, so a source behind a browser check (status `challenge`) fails as it would
for any plain client, and `renderedHtml` returns `null`. Use `--proxy URL` only for a site your own
network blocks, and run one command at a time against a site: repeated runs can get your address
banned. Once a run is good, record it and replay it instead of repeating it:

```bash
"$HONDANA" --index dist --unsigned --record rec snapshot <id> > a.json
"$HONDANA" --index dist --unsigned --replay rec snapshot <id> > b.json   # offline; b.json equals a.json
```

`--replay` conflicts with `--record` and `--proxy`. `npm run record` and `npm test` do this for
every source; see the README's [replay tests](../README.md#replay-tests).
