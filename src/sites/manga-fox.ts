import {
  dates,
  defineSource,
  errors,
  html,
  http,
  signals,
  text,
  type ChapterInput,
  type ContentType,
  type Document,
  type Element,
  type FilterOptions,
  type MangaInput,
  type MangaState,
  type PageInput,
  type Tag,
} from "hondana";
import { parseF32 } from "../lib/json";
import { lastPathSegment, toAbsoluteUrl, uniqueBy, urlEncode } from "../lib/sites1-util";

/**
 * Manga Fox (fanfox.net). Pages come from the mobile "roll" reader (the desktop one packs them in
 * JS); their URLs carry a token that expires within a day. Adult titles need the site's own
 * `isAdult=1` cookie, the one its confirmation button sets.
 */

const PAGE_SIZE = 70;
const ADULT_COOKIE = { Cookie: "isAdult=1" };
const HIDDEN_GENRES = ["lolicon", "shotacon"];
const ADULT_GENRES = ["adult", "mature", "smut", "hentai"];

/** The advanced search's genre ids, by directory slug. */
const GENRE_IDS: [string, number][] = [
  ["action", 1],
  ["adventure", 2],
  ["comedy", 3],
  ["drama", 4],
  ["fantasy", 5],
  ["martial-arts", 6],
  ["shounen", 7],
  ["horror", 8],
  ["supernatural", 9],
  ["harem", 10],
  ["psychological", 11],
  ["romance", 12],
  ["school-life", 13],
  ["shoujo", 14],
  ["mystery", 15],
  ["sci-fi", 16],
  ["seinen", 17],
  ["tragedy", 18],
  ["ecchi", 19],
  ["sports", 20],
  ["slice-of-life", 21],
  ["mature", 22],
  ["shoujo-ai", 23],
  ["webtoons", 24],
  ["doujinshi", 25],
  ["one-shot", 26],
  ["smut", 27],
  ["yaoi", 28],
  ["josei", 29],
  ["historical", 30],
  ["shounen-ai", 31],
  ["gender-bender", 32],
  ["adult", 33],
  ["yuri", 34],
  ["mecha", 35],
  ["lolicon", 36],
  ["shotacon", 37],
];
const STATES: MangaState[] = ["ONGOING", "FINISHED"];
const TYPES: ContentType[] = ["MANGA", "MANHWA", "MANHUA", "COMICS", "WESTERN_COMICS", "OTHER"];

function genreIds(tags: Tag[]): string {
  const ids: number[] = [];
  for (const t of tags) {
    const found = GENRE_IDS.find(([slug]) => slug === t.id);
    if (found !== undefined) ids.push(found[1]);
  }
  return ids.join(",");
}

/** The advanced search's `type` radio. */
function typeId(kind: ContentType): number | undefined {
  switch (kind) {
    case "MANGA":
      return 1;
    case "MANHWA":
      return 2;
    case "MANHUA":
      return 3;
    case "COMICS":
      return 4;
    case "WESTERN_COMICS":
      return 5;
    case "OTHER":
      return 7;
    default:
      return undefined;
  }
}

const CHAPTER_NUMBER = /\/c(\d+(?:\.\d+)?)\//;

interface ChapterRow {
  url: string;
  name: string;
  number: number | undefined;
  date: number;
}

/**
 * By number when both have one and they differ, else later rows first. It isn't a total order when
 * some rows lack a number, so this is a stable insertion sort.
 */
function sortRows(rows: ChapterRow[]): ChapterRow[] {
  type Item = { index: number; row: ChapterRow };
  const less = (l: Item, r: Item): boolean =>
    l.row.number !== undefined && r.row.number !== undefined && l.row.number !== r.row.number
      ? l.row.number < r.row.number
      : l.index > r.index;
  const out: Item[] = [];
  rows.forEach((row, index) => {
    const item: Item = { index, row };
    let at = out.length;
    while (at > 0 && less(item, out[at - 1] as Item)) at -= 1;
    out.splice(at, 0, item);
  });
  return out.map((i) => i.row);
}

/** Covers work without the expiring token, so it's dropped. */
function stableCover(url: string): string {
  let clean = url.split("?")[0] ?? url;
  if (clean.startsWith("//")) clean = `https:${clean}`;
  if (clean.startsWith("http://")) clean = `https://${clean.slice("http://".length)}`;
  return clean;
}

/** "/manga/x/v01/c012.5/1.html" → 12.5 */
function chapterNumber(url: string): number | undefined {
  const m = CHAPTER_NUMBER.exec(url);
  return m ? parseF32(m[1] as string) : undefined;
}

/** "/manga/<slug>/[vNN/]cNNN/1.html" → the mobile roll reader. */
function rollPath(chapterUrl: string): string {
  return chapterUrl.startsWith("/manga/") ? `/roll_manga/${chapterUrl.slice("/manga/".length)}` : chapterUrl;
}

const textOpt = (e: Element | null | undefined): string | undefined => {
  const t = e?.text() ?? "";
  return t === "" ? undefined : t;
};
const attrOpt = (e: Element | null | undefined, name: string): string | undefined => {
  const v = e?.attr(name) ?? "";
  return v === "" ? undefined : v;
};

/** A genre link: the last path segment as the id, the link text as the title (neither empty). */
function linkTag(a: Element): Tag | undefined {
  const key = lastPathSegment(a.attr("href"));
  if (key === "") return undefined;
  const title = textOpt(a);
  return title === undefined ? undefined : { id: key, title };
}

export default defineSource((ctx) => {
  // In the shared jar too: the host's session may drop a hand-set Cookie header.
  signals.setCookie(".fanfox.net", "isAdult", "1");

  const mobileDomain = (): string => `m.${ctx.domain()}`;

  function parse(items: Element[]): MangaInput[] {
    const domain = ctx.domain();
    const seen = new Set<string>();
    const out: MangaInput[] = [];
    for (const li of items) {
      const a = li.first("p[class$=item-title] a");
      const href = attrOpt(a, "href");
      if (a === null || href === undefined) continue;
      if (seen.has(href)) continue;
      seen.add(href);
      // Card text is truncated; the title attribute isn't.
      const title = attrOpt(a, "title") ?? textOpt(a);
      if (title === undefined) continue;
      const src = attrOpt(li.first("img"), "src");
      out.push({
        url: href,
        title,
        publicUrl: toAbsoluteUrl(href, domain),
        coverUrl: src === undefined ? null : stableCover(src),
      });
    }
    return out;
  }

  function chapters(doc: Document): ChapterInput[] {
    const seen = new Set<string>();
    // The main list (newest first) plus, on some titles, extras; ordered by number.
    const rows: ChapterRow[] = [];
    for (const a of doc.select("#chapterlist ul.detail-main-list li a")) {
      const href = attrOpt(a, "href");
      if (href === undefined) continue;
      if (seen.has(href)) continue;
      seen.add(href);
      const label = textOpt(a.first("p.title3")) ?? textOpt(a) ?? "";
      const dateText = textOpt(a.first("p.title2"));
      const date = dateText === undefined ? 0 : dates.parse("MMM dd,yyyy", dateText);
      rows.push({ url: href, name: label, number: chapterNumber(href), date });
    }
    return sortRows(rows).map((row, index) => ({
      url: row.url,
      name: row.name === "" ? `Chapter ${index + 1}` : row.name,
      number: row.number ?? index + 1,
      uploadDate: row.date,
    }));
  }

  return {
    sortOrders: ["POPULARITY", "UPDATED", "NEWEST", "RATING", "ALPHABETICAL"],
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

    async getList(offset, order, filter) {
      const page = Math.floor(offset / PAGE_SIZE) + 1;
      const domain = ctx.domain();
      const author = filter.author?.trim() || undefined;
      const query = filter.query?.trim() || undefined;
      let kind: number | undefined;
      for (const t of filter.contentTypes) {
        kind = typeId(t);
        if (kind !== undefined) break;
      }
      const year = filter.year !== undefined && filter.year !== null && filter.year > 0 ? filter.year : undefined;
      // The directory sorts but takes one genre and one status; anything more needs the
      // advanced search, which has no sort.
      const advanced =
        query !== undefined ||
        filter.tags.length > 1 ||
        filter.tagsExclude.length > 0 ||
        kind !== undefined ||
        year !== undefined ||
        author !== undefined;
      if (advanced) {
        let url = `https://${domain}/search?page=${page}&stype=1`;
        if (query !== undefined) url += `&title=${urlEncode(query)}`;
        if (filter.tags.length > 0) url += `&genres=${urlEncode(genreIds(filter.tags))}`;
        if (filter.tagsExclude.length > 0) url += `&nogenres=${urlEncode(genreIds(filter.tagsExclude))}`;
        // One "completed" radio: both states mean either.
        const only = filter.states.length === 1 ? filter.states[0] : undefined;
        const st = only === "ONGOING" ? 1 : only === "FINISHED" ? 2 : 0;
        url += `&st=${st}&type=${kind ?? 0}`;
        if (year !== undefined) url += `&released_method=eq&released=${year}`;
        if (author !== undefined) url += `&author_method=cw&author=${urlEncode(author)}`;
        const body = await http.getText(url);
        const doc = html.parse(body, url);
        return parse(doc.select("ul.manga-list-4-list > li"));
      }
      let path = "/directory/";
      const tag = filter.tags[0];
      if (tag !== undefined) path += `${tag.id}/`;
      if (filter.states.length === 1 && filter.states[0] === "ONGOING") path += "ongoing/";
      else if (filter.states.length === 1 && filter.states[0] === "FINISHED") path += "completed/";
      if (page > 1) path += `${page}.html`;
      let suffix = "";
      switch (order) {
        case "UPDATED":
          suffix = "?latest";
          break;
        case "NEWEST":
          suffix = "?news";
          break;
        case "RATING":
          suffix = "?rating";
          break;
        case "ALPHABETICAL":
          suffix = "?az";
          break;
      }
      const url = `https://${domain}${path}${suffix}`;
      const body = await http.getText(url);
      const doc = html.parse(body, url);
      return parse(doc.select("ul.manga-list-1-list > li"));
    },

    async getDetails(manga) {
      const url = toAbsoluteUrl(manga.url, ctx.domain());
      const body = await http.getText(url, ADULT_COOKIE);
      const doc = html.parse(body, url);

      const tags: Tag[] = uniqueBy(
        doc
          .select("p.detail-info-right-tag-list a")
          .map(linkTag)
          .filter((t): t is Tag => t !== undefined),
        (t) => t.id,
      );
      const authors = doc
        .select("p.detail-info-right-say a")
        .map((a) => textOpt(a))
        .filter((t): t is string => t !== undefined);
      const isNsfw = manga.isNsfw || tags.some((t) => ADULT_GENRES.includes(t.id));
      const coverSrc = attrOpt(doc.first("img.detail-info-cover-img"), "src");
      return {
        url: manga.url,
        title: textOpt(doc.first("span.detail-info-right-title-font")) ?? manga.title,
        isNsfw,
        ...(coverSrc !== undefined ? { coverUrl: stableCover(coverSrc) } : {}),
        tags,
        state: text.stateFromLabel(doc.first("span.detail-info-right-title-tip")?.text() ?? ""),
        author: authors.length === 0 ? null : authors.join(", "),
        chapters: chapters(doc),
        description:
          textOpt(doc.first("p.fullcontent")) ?? textOpt(doc.first("p.detail-info-right-content")) ?? null,
      };
    },

    async getPages(chapter) {
      const url = `https://${mobileDomain()}${rollPath(chapter.url)}`;
      const body = await http.getText(url, ADULT_COOKIE);
      const doc = html.parse(body, url);
      const seen = new Set<string>();
      const pages: PageInput[] = [];
      for (const img of doc.select("img[data-original]")) {
        let src = img.attr("data-original");
        if (src === "") continue;
        if (src.startsWith("//")) src = `https:${src}`;
        // The token changes on every load; the id must not.
        const stable = src.split("?")[0] ?? src;
        if (seen.has(stable)) continue;
        seen.add(stable);
        pages.push({ url: src });
      }
      if (pages.length === 0 && doc.root.text().includes("licensed and not available")) {
        throw errors.parse("Manga Fox has removed this chapter (licensed).");
      }
      return pages;
    },

    async getFilterOptions(): Promise<FilterOptions> {
      const url = `https://${ctx.domain()}/directory/`;
      const body = await http.getText(url);
      const doc = html.parse(body, url);
      const STATUS_KEYS = ["updated", "completed", "ongoing", "directory"];
      const tags = doc
        .select("div.browse-bar-filter-list ul li a[title]")
        .map(linkTag)
        .filter((t): t is Tag => t !== undefined && !STATUS_KEYS.includes(t.id) && !HIDDEN_GENRES.includes(t.id));
      return { availableTags: uniqueBy(tags, (t) => t.id), availableStates: STATES, availableContentTypes: TYPES };
    },
  };
});
