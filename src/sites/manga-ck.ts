import {
  type ChapterInput,
  type ContentType,
  dates,
  defineSource,
  errors,
  html,
  http,
  type ListFilter,
  type MangaInput,
  type MangaState,
  type Tag,
  text,
} from "hondana";
import { get, isObject, strOf, type JsonObject } from "../lib/json";
import { requirePages } from "../lib/chapters";
import { attrOpt, textOpt } from "../lib/dom";
import { intOf } from "../lib/json";
import { capitalized, nonEmpty, trimNonEmpty, uniqueBy } from "../lib/text";
import { toAbsoluteUrl, urlEncode, urlPath } from "../lib/url";

/** mangack.com: titles from the WordPress REST API, chapters and pages from the HTML. */

const PAGE_SIZE = 24;
const STATES: MangaState[] = ["ONGOING", "FINISHED", "PAUSED"];
const TYPES: ContentType[] = ["MANGA", "MANHWA", "MANHUA"];

/** Term ids of the `manga-status` taxonomy. */
const stateTerm = (s: MangaState): number | undefined =>
  s === "ONGOING" ? 34 : s === "FINISHED" ? 35 : s === "PAUSED" ? 347 : undefined;

/** Term ids of the `comic-type` taxonomy. */
const typeTerm = (t: ContentType): number | undefined =>
  t === "MANGA" ? 30 : t === "MANHWA" ? 32 : t === "MANHUA" ? 31 : undefined;

const idList = (ids: number[]) => ids.map(String).join(",");

/** An i64 tag id as the site's term id. */
function termId(id: string): number | undefined {
  return /^[+-]?\d+$/.test(id) && Number.isSafeInteger(Number(id)) ? Number(id) : undefined;
}

/** The `wp:term` groups (arrays of objects), flattened: any element of the wrong shape voids the lot. */
function embeddedTerms(row: unknown): JsonObject[] {
  const groups = get(get(row, "_embedded"), "wp:term");
  if (!Array.isArray(groups)) return [];
  const terms: JsonObject[] = [];
  for (const group of groups) {
    if (!Array.isArray(group)) return [];
    for (const term of group) {
      if (!isObject(term)) return [];
      terms.push(term);
    }
  }
  return terms;
}

export default defineSource((ctx) => {
  const api = () => `https://${ctx.domain()}/wp-json/wp/v2`;

  /** Covers in one request; `_embed` crashes the theme's PHP on some attachments. */
  async function coverUrls(ids: number[]): Promise<Map<number, string>> {
    const wanted = ids.filter((id) => id > 0);
    const result = new Map<number, string>();
    if (wanted.length === 0) return result;
    const url = `${api()}/media?include=${idList(wanted)}&per_page=${wanted.length}&_fields=id,source_url`;
    let rows: unknown;
    try {
      rows = await http.getJson(url);
    } catch {
      return result;
    }
    for (const row of Array.isArray(rows) ? rows : []) {
      const id = intOf(row, "id");
      const src = strOf(row, "source_url");
      if (id !== undefined && src !== undefined) result.set(id, src);
    }
    return result;
  }

  /** Ids of a taxonomy's terms matching `query` (e.g. `slug=2022`, `search=name`). */
  async function termIds(taxonomy: string, query: string): Promise<number[]> {
    const json = await http.getJson(`${api()}/${taxonomy}?${query}&per_page=100&_fields=id`);
    return (Array.isArray(json) ? json : []).map((r) => intOf(r, "id")).filter((i): i is number => i !== undefined);
  }

  function mangaOf(row: unknown, cover: string | undefined): MangaInput | undefined {
    const link = strOf(row, "link");
    if (link === undefined) return undefined;
    const rendered = strOf(get(row, "title"), "rendered");
    const title = nonEmpty(rendered === undefined ? undefined : text.decodeHtmlEntities(rendered));
    if (title === undefined) return undefined;
    return { url: urlPath(link) ?? "", title, publicUrl: link, coverUrl: cover ?? null };
  }

  return {
    sortOrders: ["UPDATED", "NEWEST", "NEWEST_ASC", "ALPHABETICAL", "ALPHABETICAL_DESC", "RELEVANCE"],
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      isMultipleTagsSupported: true,
      isTagsExcludeSupported: true,
      isYearSupported: true,
      isAuthorSupported: true,
      availableStates: STATES,
      availableContentTypes: TYPES,
    },
    listPageSize: PAGE_SIZE,

    async getList(offset, order, filter: ListFilter) {
      const page = Math.floor(offset / PAGE_SIZE) + 1;
      let url = `${api()}/manga?per_page=${PAGE_SIZE}&page=${page}&_fields=id,link,title,featured_media`;
      const query = trimNonEmpty(filter.query);
      if (query !== undefined) url += `&search=${urlEncode(query)}`;
      url +=
        order === "RELEVANCE" && query !== undefined
          ? "" // WordPress refuses relevance without a search term.
          : order === "NEWEST"
            ? "&orderby=date&order=desc"
            : order === "NEWEST_ASC"
              ? "&orderby=date&order=asc"
              : order === "ALPHABETICAL"
                ? "&orderby=title&order=asc"
                : order === "ALPHABETICAL_DESC"
                  ? "&orderby=title&order=desc"
                  : "&orderby=modified&order=desc";
      if (filter.tags.length > 0) {
        const ids = idList(filter.tags.map((t) => termId(t.id)).filter((i): i is number => i !== undefined));
        url += `&Genres%5Bterms%5D=${ids}&Genres%5Boperator%5D=AND`;
      }
      if (filter.tagsExclude.length > 0) {
        const ids = idList(filter.tagsExclude.map((t) => termId(t.id)).filter((i): i is number => i !== undefined));
        url += `&Genres_exclude=${ids}`;
      }
      const states = filter.states.map(stateTerm).filter((i): i is number => i !== undefined);
      if (states.length > 0) url += `&manga-status=${idList(states)}`;
      const types = filter.contentTypes.map(typeTerm).filter((i): i is number => i !== undefined);
      if (types.length > 0) url += `&comic-type=${idList(types)}`;
      // Years and authors are taxonomies too: look their terms up first; no term, no titles.
      if (filter.year !== undefined && filter.year !== null && filter.year > 0) {
        const ids = await termIds("realised", `slug=${filter.year}`);
        if (ids.length === 0) return [];
        url += `&realised=${idList(ids)}`;
      }
      const author = trimNonEmpty(filter.author);
      if (author !== undefined) {
        const ids = await termIds("authors", `search=${urlEncode(author)}`);
        if (ids.length === 0) return [];
        url += `&authors=${idList(ids)}`;
      }

      let json: unknown;
      try {
        json = await http.getJson(url);
      } catch (e) {
        // WordPress answers a page past the end with 400.
        if (errors.httpStatus(e) === 400 && page > 1) return [];
        throw e;
      }
      const rows: unknown[] = Array.isArray(json) ? json : [];
      const covers = await coverUrls(rows.map((r) => intOf(r, "featured_media")).filter((i): i is number => i !== undefined));
      const out: MangaInput[] = [];
      for (const row of rows) {
        const media = intOf(row, "featured_media");
        const m = mangaOf(row, media === undefined ? undefined : covers.get(media));
        if (m !== undefined) out.push(m);
      }
      return out;
    },

    async getDetails(manga) {
      const segments = manga.url.split("/").filter((s) => s !== "");
      const slug = segments[segments.length - 1] ?? "";
      const pageUrl = toAbsoluteUrl(manga.url, ctx.domain());
      // Optional: the page alone has the chapters.
      const infoUrl = `${api()}/manga?slug=${urlEncode(slug)}&_embed=wp:term&_fields=id,title,content,_links,_embedded`;
      const [info, page] = await Promise.allSettled([http.getJson(infoUrl), http.getText(pageUrl)]);
      if (page.status === "rejected") throw page.reason;
      const infoRows = info.status === "fulfilled" ? info.value : undefined;
      const row: unknown = Array.isArray(infoRows) ? infoRows[0] : undefined;

      const terms = embeddedTerms(row);
      const names = (taxonomy: string): string[] =>
        terms
          .filter((t) => strOf(t, "taxonomy") === taxonomy)
          .map((t) => {
            const n = strOf(t, "name");
            return n === undefined ? undefined : nonEmpty(text.decodeHtmlEntities(n));
          })
          .filter((n): n is string => n !== undefined);
      const genreTags: Tag[] = [];
      for (const t of terms) {
        if (strOf(t, "taxonomy") !== "Genres") continue;
        const id = intOf(t, "id");
        const name = strOf(t, "name");
        if (id === undefined || name === undefined) continue;
        genreTags.push({ id: String(id), title: text.decodeHtmlEntities(name) });
      }
      const tags = uniqueBy(genreTags, (t) => t.id);

      const doc = html.parse(page.value, pageUrl);
      // The synopsis's first paragraph; the second repeats the alternative names.
      const content = strOf(get(row, "content"), "rendered");
      const description =
        (content === undefined ? undefined : textOpt(html.parse(content, pageUrl).first("p"))) ??
        textOpt(doc.first("td.manga-description p"));

      const rows: { href: string; name: string; date: number }[] = [];
      for (const li of doc.select("ul.chapterslist li")) {
        const a = li.first("a");
        const href = attrOpt(a, "href");
        if (a === null || href === undefined) continue;
        rows.push({ href, name: a.ownText(), date: dates.parseRelativeEnglish(textOpt(li.first(".entry-date"))) });
      }
      const chapters: ChapterInput[] = uniqueBy([...rows].reverse(), (r) => r.href).map((r, index) => {
        const number = text.chapterNumberInUrl(r.href);
        const name = nonEmpty(r.name);
        return {
          url: r.href,
          name: name !== undefined ? capitalized(name) : `Chapter ${index + 1}`,
          number: number === 0 ? index + 1 : number,
          uploadDate: r.date,
        };
      });

      const rendered = strOf(get(row, "title"), "rendered");
      const title = nonEmpty(rendered === undefined ? undefined : text.decodeHtmlEntities(rendered));
      const authors = names("authors");
      const status = names("manga-status")[0];
      return {
        url: manga.url,
        title: title ?? textOpt(doc.first("h1.entry-title")) ?? manga.title,
        altTitle: names("alternative")[0] ?? manga.altTitle ?? null,
        coverUrl: doc.first(".manga-cover img, .ifenzi-cover img")?.imageSrc() ?? manga.coverUrl ?? null,
        tags: tags.length === 0 ? manga.tags : tags,
        state: (status === undefined ? null : text.stateFromLabel(status)) ?? manga.state ?? null,
        author: authors.length === 0 ? (manga.author ?? null) : authors.join(", "),
        chapters,
        description: description ?? manga.description ?? null,
      };
    },

    async getPages(chapter) {
      const domain = ctx.domain();
      const url = toAbsoluteUrl(chapter.url, domain);
      const doc = html.parse(await http.getText(url), url);
      // Older chapters: `img.aligncenter` in `.entry-content`. Newer ones (late 2026, on
      // imgx.mghcdn.com) sit under random class names, alt "<Title> - chapter N - #K".
      const srcs = (css: string) =>
        doc.select(css).map((i) => i.imageSrc()).filter((s): s is string => s !== null);
      let found = srcs("img.aligncenter");
      if (found.length === 0) found = srcs("img[alt*=' - chapter ']");
      if (found.length === 0) found = srcs(".entry-content img");
      return requirePages(found.map((s) => toAbsoluteUrl(s, domain)), chapter.url, domain);
    },

    async getFilterOptions() {
      const json = await http.getJson(`${api()}/Genres?per_page=100&_fields=id,name,count`);
      const tags: Tag[] = [];
      for (const row of Array.isArray(json) ? json : []) {
        const id = intOf(row, "id");
        const name = strOf(row, "name");
        if (id === undefined || name === undefined) continue;
        if ((intOf(row, "count") ?? 0) <= 0) continue;
        tags.push({ id: String(id), title: text.decodeHtmlEntities(name) });
      }
      return { availableTags: tags, availableStates: STATES, availableContentTypes: TYPES };
    },
  };
});
