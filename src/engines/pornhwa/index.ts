import {
  defineSource,
  errors,
  html,
  http,
  text,
  type ChapterInput,
  type ContentType,
  type Element,
  type FilterOptions,
  type MangaInput,
  type PageInput,
  type Tag,
} from "hondana";
import { charCount, formatNumber, nonEmpty, slugAfter, uniqueBy, urlEncode } from "../../lib/engines-a-util";
import { parseRelativeEnglish } from "../../lib/engines-a-dates";

/**
 * pornhwa.me and pornhwa.pro: the same static site, differing in their series path and paging.
 *
 * `params`: `seriesPath` ("/read/" or "/manhwa/"), `pageSize`, `listPath` ("/lists" or "/manhwa-list"),
 * `pageStyle` ("path": `<list>/<n>`, "query": `?page=<n>`), `genreBrowse` (true: `/genre/<id>` listings),
 * `typeBrowse` (true: `/type/<manhwa|manga>/` listings and those content types).
 */

const TYPE_BROWSE: ContentType[] = ["MANHWA", "MANGA"];

function typeBrowseSlug(t: ContentType): string | undefined {
  return t === "MANHWA" ? "manhwa" : t === "MANGA" ? "manga" : undefined;
}

function cleanTitle(raw: string): string {
  return raw.startsWith("Comic ") ? raw.slice("Comic ".length) : raw;
}

/** Each word's first letter upper-cased, the rest lower-cased (letters and digits form words). */
function capitalized(s: string): string {
  let out = "";
  let wordStart = true;
  for (const c of s) {
    if (/[\p{L}\p{N}]/u.test(c)) {
      out += wordStart ? c.toUpperCase() : c.toLowerCase();
      wordStart = false;
    } else {
      out += c;
      wordStart = true;
    }
  }
  return out;
}

/** The chapter is the largest group sharing a CDN directory; among equal groups, the one seen first. */
function largestDirectoryGroup(urls: string[]): Set<string> {
  const dir = (u: string) => {
    const i = u.lastIndexOf("/");
    return i < 0 ? "" : u.slice(0, i);
  };
  const groups: [string, string[]][] = [];
  for (const u of urls) {
    const d = dir(u);
    const existing = groups.find(([k]) => k === d);
    if (existing === undefined) groups.push([d, [u]]);
    else existing[1].push(u);
  }
  let best: string[] | undefined;
  for (const [, g] of groups) if (best === undefined || best.length < g.length) best = g;
  return new Set(best ?? []);
}

interface ChapterRow {
  url: string;
  name: string | undefined;
  date: string | undefined;
  number: number;
}

/** First `Series` JSON-LD object on the page. */
function jsonLdSeries(doc: { select(css: string): Element[] }): Record<string, unknown> | undefined {
  for (const script of doc.select("script[type=application/ld+json]")) {
    try {
      const v: unknown = JSON.parse(script.data());
      if (typeof v === "object" && v !== null && !Array.isArray(v)) {
        const type = (v as Record<string, unknown>)["@type"];
        if (typeof type === "string" && type.endsWith("Series")) return v as Record<string, unknown>;
      }
    } catch {
      // not JSON
    }
  }
  return undefined;
}

function chapterRow(a: Element): ChapterRow {
  const href = a.attr("href");
  const spans = a.select("span");
  const label = spans.length > 0 ? (spans[0] as Element).text() : a.text();
  const lower = label.toLowerCase();
  const isButton = lower.startsWith("first") || lower.startsWith("last") || lower.startsWith("read");
  return {
    number: Math.fround(text.chapterNumberInUrl(href)),
    url: href,
    name: isButton ? undefined : nonEmpty(label),
    date: spans.length > 1 ? (spans[spans.length - 1] as Element).text() : undefined,
  };
}

export default defineSource((ctx) => {
  const params = ctx.params;
  const seriesPath = typeof params["seriesPath"] === "string" ? params["seriesPath"] : "/read/";
  const pageSize = typeof params["pageSize"] === "number" ? params["pageSize"] : 40;
  const listPath = typeof params["listPath"] === "string" ? params["listPath"] : "/lists";
  const queryPaging = params["pageStyle"] === "query";
  const genreBrowse = params["genreBrowse"] === true;
  const typeBrowse = params["typeBrowse"] === true;

  function parseList(source: string, base: string): MangaInput[] {
    const doc = html.parse(source, base);
    // A card links twice (cover and title); merge by href.
    const order: string[] = [];
    const titles = new Map<string, string>();
    const covers = new Map<string, string>();

    for (const a of doc.select(`a[href*='${seriesPath}']`)) {
      const href = nonEmpty(a.attr("href"));
      if (href === undefined) continue;
      const slug = slugAfter(href, seriesPath);
      if (slug === undefined || slug === "" || href.includes("/chapter-")) continue;
      if (!titles.has(href) && !covers.has(href)) order.push(href);
      const img = a.first("img");
      if (img !== null) {
        const src = img.imageSrc();
        if (src !== null) covers.set(href, src);
        const alt = nonEmpty(img.attr("alt"));
        if (alt !== undefined && !titles.has(href)) titles.set(href, alt);
      }
      // The title anchor carries title="Comic <name>".
      const attr = nonEmpty(a.attr("title"));
      if (attr !== undefined) {
        titles.set(href, cleanTitle(attr));
      } else {
        const t = nonEmpty(a.text());
        if (t !== undefined && charCount(t) > 1 && !titles.has(href)) titles.set(href, t);
      }
    }

    const out: MangaInput[] = [];
    for (const href of order) {
      const title = titles.get(href);
      if (title === undefined || title === "") continue;
      const cover = covers.get(href);
      out.push({ url: href, title, isNsfw: true, coverUrl: cover === undefined ? null : ctx.absoluteUrl(cover) });
    }
    return out;
  }

  return {
    sortOrders: ["UPDATED"],
    filterCapabilities: {
      isSearchSupported: true,
      // Only .pro browses by type; neither site has a genre index.
      availableContentTypes: typeBrowse ? TYPE_BROWSE : [],
    },
    listPageSize: pageSize,

    async getList(offset, _order, filter) {
      const page = Math.floor(offset / pageSize) + 1;
      const query = filter.query?.trim();
      let base: string;
      const tag = filter.tags[0];
      let kind: string | undefined;
      if (typeBrowse) {
        for (const t of filter.contentTypes) {
          kind = typeBrowseSlug(t);
          if (kind !== undefined) break;
        }
      }
      if (query) base = `/search/${urlEncode(query)}`;
      else if (tag !== undefined && genreBrowse) base = `/genre/${tag.id}`;
      else if (kind !== undefined) base = `/type/${kind}/`;
      else base = listPath;
      // .pro's "?page=N" returns pages 1…N together.
      const suffix = page > 1 ? (queryPaging ? `?page=${page}` : `/${page}`) : "";
      const url = `https://${ctx.domain()}${base}${suffix}`;
      const body = await http.getText(url);
      return parseList(body, url);
    },

    async getDetails(manga) {
      const url = ctx.absoluteUrl(manga.url);
      const doc = await http.getHtml(url);
      const series = jsonLdSeries(doc);

      // Chapter links appear as buttons and in the list: dedupe, then sort by number.
      const seen = new Set<string>();
      const rows: ChapterRow[] = [];
      for (const a of doc.select("a[href*='/chapter-']")) {
        const href = nonEmpty(a.attr("href"));
        if (href === undefined || seen.has(href)) continue;
        seen.add(href);
        rows.push(chapterRow(a));
      }
      rows.sort((a, b) => a.number - b.number);

      const chapters: ChapterInput[] = rows.map((row, i) => ({
        url: row.url,
        name: row.name ?? `Chapter ${formatNumber(row.number)}`,
        number: row.number > 0 ? row.number : i + 1,
        uploadDate: parseRelativeEnglish(row.date),
      }));

      const found: Tag[] = [];
      for (const a of doc.select("a[href*='/genre/']")) {
        const key = slugAfter(a.attr("href"), "/genre/");
        if (key === undefined || key === "") continue;
        found.push({ id: key, title: nonEmpty(a.text()) ?? capitalized(key) });
      }

      const seriesStr = (key: string): string | undefined => {
        const v = series?.[key];
        return typeof v === "string" ? v : undefined;
      };
      return {
        url: manga.url,
        title: seriesStr("name") ?? manga.title,
        isNsfw: true,
        coverUrl: seriesStr("image") ?? doc.meta("og:image") ?? manga.coverUrl,
        tags: uniqueBy([...manga.tags, ...found], (t) => t.id),
        state: null,
        chapters,
        description: seriesStr("description") ?? doc.meta("og:description"),
      };
    },

    async getPages(chapter) {
      const url = ctx.absoluteUrl(chapter.url);
      const body = await http.getText(url);
      const doc = html.parse(body, url);
      // .me classes reader images; .pro doesn't.
      let imgs = doc.select("img.chapter-img");
      if (imgs.length === 0) imgs = doc.select("img[data-src]");
      const seen = new Set<string>();
      const urls: string[] = [];
      for (const img of imgs) {
        const raw = img.imageSrc();
        if (raw === null) continue;
        const src = ctx.absoluteUrl(raw);
        if (src.startsWith("http") && !seen.has(src)) {
          seen.add(src);
          urls.push(src);
        }
      }
      const group = largestDirectoryGroup(urls);
      if (group.size === 0) throw errors.parse(`No images for ${url}`);
      return urls.filter((u) => group.has(u)).map((u): PageInput => ({ url: u }));
    },

    async getFilterOptions(): Promise<FilterOptions> {
      return { availableTags: [], availableContentTypes: typeBrowse ? TYPE_BROWSE : [] };
    },
  };
});
