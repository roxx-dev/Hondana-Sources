import {
  dates,
  defineSource,
  html,
  http,
  text,
  type ChapterInput,
  type ContentType,
  type MangaInput,
  type MangaState,
  type SortOrder,
  type Tag,
} from "hondana";
import { get, isObject, strOf } from "../lib/json";
import { attrOpt, textOpt } from "../lib/dom";
import { strings } from "../lib/json";
import { queryText, uniqueBy } from "../lib/text";
import { toAbsoluteUrl, urlEncode } from "../lib/url";

const PAGE_SIZE = 30;
const STATES: MangaState[] = ["ONGOING", "FINISHED", "PAUSED", "ABANDONED"];
const TYPES: ContentType[] = ["MANGA", "MANHWA", "MANHUA", "COMICS"];

/** The search form's `status[]` values. */
function stateCode(state: MangaState): number | null {
  switch (state) {
    case "ONGOING": return 1;
    case "FINISHED": return 2;
    case "PAUSED": return 3;
    case "ABANDONED": return 4;
    default: return null;
  }
}

/** The search form's `type[]` values ("other" is labelled Webcomic). */
function typeKey(kind: ContentType): string | null {
  switch (kind) {
    case "MANGA": return "manga";
    case "MANHWA": return "manhwa";
    case "MANHUA": return "manhua";
    case "COMICS": return "other";
    default: return null;
  }
}

/** The schema.org Book block, steadier than the page's CSS. */
function jsonLdBook(doc: ReturnType<typeof html.parse>): Record<string, unknown> | null {
  for (const script of doc.select("script[type=application/ld+json]")) {
    let object: unknown;
    try {
      object = JSON.parse(script.data());
    } catch {
      continue;
    }
    if (!isObject(object)) continue;
    const type = strOf(object, "@type");
    if (type === "Book" || type === "ComicSeries") return object;
  }
  return null;
}

/** MangaPark (mangapark.cc). Browsing is the search form; `?q=*` stands in for no query. */
export default defineSource((ctx) => {
  function parseCards(doc: ReturnType<typeof html.parse>): MangaInput[] {
    const domain = ctx.domain();
    const seen = new Set<string>();
    const out: MangaInput[] = [];
    for (const a of doc.select("a[href^='/manga/']")) {
      const href = attrOpt(a, "href");
      if (href === undefined) continue;
      if (seen.has(href)) continue;
      seen.add(href);
      const img = a.first("img");
      const title = attrOpt(a, "title") ?? (img ? attrOpt(img, "alt") : null) ?? a.text().trim();
      // Anchors without a poster are breadcrumbs and buttons.
      const cover = img?.imageSrc();
      if (!cover) continue;
      if (title === "") continue;
      out.push({ url: href, title, publicUrl: toAbsoluteUrl(href, domain), coverUrl: toAbsoluteUrl(cover, domain) });
    }
    return out;
  }

  return {
    // `sort=` is accepted but ignored.
    sortOrders: ["UPDATED", "NEWEST", "RATING", "ALPHABETICAL", "ALPHABETICAL_DESC", "RELEVANCE"],
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      isMultipleTagsSupported: true,
      isYearSupported: true,
      availableStates: STATES,
      availableContentTypes: TYPES,
    },
    listPageSize: PAGE_SIZE,

    async getList(offset: number, order: SortOrder, filter) {
      const page = Math.floor(offset / PAGE_SIZE) + 1;
      const domain = ctx.domain();
      const query = queryText(filter) ?? "*";
      let sort: string;
      switch (order) {
        case "NEWEST": sort = "recently_added"; break;
        case "RATING": sort = "rating"; break;
        case "ALPHABETICAL": sort = "title_az"; break;
        case "ALPHABETICAL_DESC": sort = "title_za"; break;
        case "RELEVANCE": sort = "best_match"; break;
        default: sort = "recently_updated";
      }
      let url = `https://${domain}/search?q=${urlEncode(query)}&sort=${sort}&page=${page}`;
      for (const tag of filter.tags) url += `&genre%5B%5D=${urlEncode(tag.id)}`;
      if (filter.tags.length > 1) url += "&genre_mode=all";
      for (const state of filter.states) {
        const code = stateCode(state);
        if (code !== null) url += `&status%5B%5D=${code}`;
      }
      for (const kind of filter.contentTypes) {
        const key = typeKey(kind);
        if (key !== null) url += `&type%5B%5D=${key}`;
      }
      const year = filter.year;
      if (year !== null && year !== undefined && year > 0) url += `&year_from=${year}&year_to=${year}`;
      return parseCards(await http.getHtml(url));
    },

    async getDetails(manga) {
      const url = toAbsoluteUrl(manga.url, ctx.domain());
      const doc = await http.getHtml(url);
      const book = jsonLdBook(doc);

      // Newest-first, every language; English only.
      const rows = doc.select("li.item a[href*='/read/']").reverse();
      const seen = new Set<string>();
      const chapters: ChapterInput[] = [];
      rows.forEach((a, i) => {
        const href = attrOpt(a, "href");
        if (href === undefined) return;
        if (!href.includes("/en/") || seen.has(href)) return;
        seen.add(href);
        const spans = a.select("span");
        const name = spans[0] ? spans[0].text().trim() : null;
        const dateText = spans[1] ? spans[1].text() : null;
        chapters.push({
          url: href,
          name: (name !== null && name !== "" ? name : null) ?? attrOpt(a, "title") ?? `Chapter ${i + 1}`,
          number: i + 1,
          uploadDate: dateText === null ? 0 : dates.parse("MMM d, yyyy", dateText),
        });
      });

      const bookTags: Tag[] = (strings(get(book, "genre")) ?? []).map((g) => ({
        id: g.toLowerCase().split(" ").join("-"),
        title: g,
      }));
      const bookStr = (key: string) => strOf(book, key);
      const bookAuthor = get(book, "author");
      const authorName = isObject(bookAuthor) ? strOf(bookAuthor, "name") : undefined;

      const result: MangaInput = {
        url: manga.url,
        title: bookStr("name") ?? textOpt(doc.first("h1")) ?? manga.title,
        tags: uniqueBy([...manga.tags, ...bookTags], (t) => t.id),
        chapters,
        description: bookStr("description") ?? textOpt(doc.first("div.description div.text")),
      };
      // Fields left out keep the list values.
      const alt = textOpt(doc.first(".alt-titles-list .alt-titles-name"));
      if (alt !== undefined) result.altTitle = alt;
      const cover = bookStr("image") ?? doc.meta("og:image");
      if (cover) result.coverUrl = cover;
      if (authorName !== undefined) result.author = authorName;
      return result;
    },

    async getPages(chapter) {
      const domain = ctx.domain();
      const doc = await http.getHtml(toAbsoluteUrl(chapter.url, domain));
      // Reader images are alt-labelled "Chapter N - Page K"; their paths differ by title
      // (/storage/chapters/…, /uploads/<id>/<n>/…), and the premium banner shares the image host.
      const srcs: string[] = [];
      for (const img of doc.select("img")) {
        const src = img.imageSrc();
        if (/\bPage \d+/.test(img.attr("alt")) || (src !== null && src.includes("/chapter/"))) {
          if (src) srcs.push(src);
        }
      }
      return uniqueBy(srcs, (s) => s).map((s) => ({ url: toAbsoluteUrl(s, domain) }));
    },

    async getFilterOptions() {
      const doc = await http.getHtml(`https://${ctx.domain()}/`);
      const seen = new Set<string>();
      const tags: Tag[] = [];
      for (const a of doc.select("a[href*='/genre/']")) {
        const href = a.attr("href");
        const key = (href.slice(href.lastIndexOf("/genre/") + "/genre/".length).split("?")[0] ?? "");
        if (key === "" || seen.has(key)) continue;
        seen.add(key);
        const name = textOpt(a) ?? key.split("-").join(" ");
        tags.push({ id: key, title: text.titleCase(name) });
      }
      return { availableTags: tags, availableStates: STATES, availableContentTypes: TYPES };
    },
  };
});
