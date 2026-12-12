import {
  dates,
  defineSource,
  errors,
  html,
  http,
  text,
  type ChapterInput,
  type ContentType,
  type Manga,
  type MangaInput,
  type MangaState,
  type Tag,
} from "hondana";
import { strOf } from "../lib/json";
import { requirePages } from "../lib/chapters";
import { attrOpt, ownTextOpt, textOpt } from "../lib/dom";
import { toTitleCase, trimNonEmpty, uniqueBy } from "../lib/text";
import { toAbsoluteUrl, urlEncode } from "../lib/url";

/**
 * projectsuki.com. The reader page carries only the first image; the rest come from the site's
 * `/callpage` call.
 */

const PAGE_SIZE = 30;
const STATES: MangaState[] = ["ONGOING", "FINISHED"];
const TYPES: ContentType[] = ["MANGA", "MANHWA", "MANHUA"];
/** No genre index exists; these are the genres linked from the catalogue's book pages. */
const GENRES = [
  "action", "adult", "adventure", "comedy", "drama", "ecchi", "fantasy", "gender+bender", "harem",
  "historical", "horror", "isekai", "josei", "magic", "martial+arts", "mature", "mecha", "mystery",
  "psychological", "romance", "school+life", "sci-fi", "seinen", "shotacon", "shoujo", "shounen",
  "shounen+ai", "slice+of+life", "sports", "supernatural", "tragedy", "wuxia",
];

const statusParam = (s: MangaState): string | undefined =>
  s === "ONGOING" ? "Ongoing" : s === "FINISHED" ? "Completed" : undefined;

const originParam = (t: ContentType): string | undefined =>
  t === "MANGA" ? "jp" : t === "MANHWA" ? "kr" : t === "MANHUA" ? "cn" : undefined;

/** `read/<book>/<chapter>/1` → [book, chapter]. */
function readerIds(chapterUrl: string): [string, string] | undefined {
  const parts = chapterUrl.split("/").filter((p) => p !== "");
  if (parts.length < 3 || parts[0] !== "read") return undefined;
  return [parts[1]!, parts[2]!];
}

export default defineSource((ctx) => {
  function mangaOf(href: string, title: string, cover: string | null, domain: string): MangaInput {
    return { url: href, title, publicUrl: toAbsoluteUrl(href, domain), coverUrl: cover };
  }

  function parseBrowse(source: string, base: string): MangaInput[] {
    const doc = html.parse(source, base);
    const domain = ctx.domain();
    const items: MangaInput[] = [];
    for (const card of doc.select("div.browse")) {
      const a = card.first("h4 a[href^=/book/], h5 a[href^=/book/]");
      const href = attrOpt(a, "href");
      const label = textOpt(a);
      if (href === undefined || label === undefined) continue;
      items.push(mangaOf(href, text.decodeHtmlEntities(label), card.first("img")?.absUrl("src") ?? null, domain));
    }
    return uniqueBy(items, (m) => m.url);
  }

  function parseHome(source: string, base: string): MangaInput[] {
    const doc = html.parse(source, base);
    const domain = ctx.domain();
    const items: MangaInput[] = [];
    for (const item of doc.select("div.item")) {
      const a = item.first("p.title a[href^=/book/]");
      const href = attrOpt(a, "href");
      const title = attrOpt(a, "title") ?? textOpt(a);
      if (href === undefined || title === undefined) continue;
      items.push(mangaOf(href, text.decodeHtmlEntities(title), item.first("img")?.absUrl("src") ?? null, domain));
    }
    return uniqueBy(items, (m) => m.url);
  }

  async function browse(url: string): Promise<MangaInput[]> {
    return parseBrowse(await http.getText(url), url);
  }

  function parseChapters(doc: ReturnType<typeof html.parse>): ChapterInput[] {
    const rows: { href: string; tr: ReturnType<typeof doc.select>[number]; a: ReturnType<typeof doc.select>[number] }[] = [];
    for (const tr of doc.select("table tbody tr")) {
      const a = tr.first("a[href^=/read/]");
      const href = attrOpt(a, "href");
      if (a === null || href === undefined) continue;
      // Groups upload other languages too.
      const language = textOpt(tr.first("span[itemtype$=language]"));
      if (language !== undefined && language.toLowerCase() !== "english") continue;
      rows.push({ href, tr, a });
    }
    return uniqueBy(rows, (r) => r.href)
      .reverse()
      .map(({ href, tr, a }, index) => {
        const label = ownTextOpt(a) ?? "Chapter";
        const title = trimNonEmpty(a.attr("title"));
        const name = title !== undefined ? `${label} - ${title}` : label;
        return {
          url: href,
          name: text.decodeHtmlEntities(name),
          number: text.chapterNumber(label) ?? index + 1,
          volume: 0,
          scanlator: textOpt(tr.first("a[href^=/group/]")) ?? null,
          uploadDate: dates.parse("dd-MM-yyyy", tr.first("span[itemtype$=dateCreated]")?.attr("title") ?? ""),
        };
      });
  }

  function parseDetails(source: string, base: string, manga: Manga): MangaInput {
    const doc = html.parse(source, base);
    const row = (label: string) => {
      const r = doc
        .select("div.row.py-1")
        .find((r) => (textOpt(r.first("div.strong")) ?? "").startsWith(label));
      return r?.first("div.col-8") ?? null;
    };
    const tags: Tag[] = [];
    for (const a of row("Genre")?.select("a[href^=/genre/]") ?? []) {
      const key = text.lastPathSegment(a.attr("href"));
      const title = textOpt(a);
      if (key === "" || title === undefined) continue;
      tags.push({ id: key, title });
    }
    const authors = (row("Author")?.select("a") ?? []).map(textOpt).filter((t): t is string => t !== undefined);
    const status = textOpt(row("Status"));
    return {
      url: manga.url,
      title:
        (() => {
          const t = textOpt(doc.first("h2[itemprop=title]"));
          return t === undefined ? undefined : text.decodeHtmlEntities(t);
        })() ?? manga.title,
      altTitle: textOpt(row("Alternative")) ?? manga.altTitle ?? null,
      coverUrl: doc.first("img.img-thumbnail")?.absUrl("src") ?? manga.coverUrl ?? null,
      tags: uniqueBy(tags, (t) => t.id),
      state: status === undefined ? null : text.stateFromLabel(status),
      author: authors.length === 0 ? null : authors.join(", "),
      chapters: parseChapters(doc),
      description: textOpt(doc.first("#descriptionCollapse")) ?? null,
    };
  }

  return {
    // "Latest" is the home page's single list; A–Z is the paged browse list.
    sortOrders: ["UPDATED", "ALPHABETICAL"],
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      isAuthorSupported: true,
      availableStates: STATES,
      availableContentTypes: TYPES,
    },
    listPageSize: PAGE_SIZE,

    async getList(offset, order, filter) {
      const page = Math.floor(offset / PAGE_SIZE); // the site counts from 0
      const base = `https://${ctx.domain()}`;
      // Advanced search takes status, origin and author (with or without a query) but no genre.
      let adv = "";
      const status = filter.states.map(statusParam).find((s) => s !== undefined);
      if (status !== undefined) adv += `&status=${status}`;
      const origin = filter.contentTypes.map(originParam).find((s) => s !== undefined);
      if (origin !== undefined) adv += `&origin=${origin}`;
      const author = trimNonEmpty(filter.author);
      if (author !== undefined) adv += `&author=${urlEncode(author)}`;
      const query = trimNonEmpty(filter.query);
      const tag = filter.tags[0];
      if (tag !== undefined) {
        if (query !== undefined || adv !== "") {
          throw errors.unsupported("Genres can't be combined with search or other filters here.");
        }
        return browse(`${base}/genre/${tag.id}/${page}`);
      }
      if (query !== undefined || adv !== "") {
        const q = urlEncode(query ?? "");
        return browse(`${base}/search?q=${q}${adv === "" ? adv : adv + "&adv=1"}&page=${page}`);
      }
      if (order === "ALPHABETICAL") return browse(`${base}/browse/${page}`);
      if (page !== 0) return [];
      const url = `${base}/`;
      return parseHome(await http.getText(url), url);
    },

    async getFilterOptions() {
      return {
        availableTags: GENRES.map((g) => ({ id: g, title: toTitleCase(g.replace(/\+/g, " ")) })),
        availableStates: STATES,
        availableContentTypes: TYPES,
      };
    },

    async getDetails(manga) {
      const url = toAbsoluteUrl(manga.url, ctx.domain());
      return parseDetails(await http.getText(url), url, manga);
    },

    async getPages(chapter) {
      const domain = ctx.domain();
      const ids = readerIds(chapter.url);
      if (ids === undefined) return requirePages([], chapter.url, domain);
      const [book, chapterId] = ids;
      const referer = toAbsoluteUrl(chapter.url, domain);
      const response = await http.post(
        `https://${domain}/callpage`,
        JSON.stringify({ bookid: book, chapterid: chapterId, first: "true" }),
        { "Content-Type": "application/json;charset=UTF-8", Referer: referer },
      );
      const fragment = html.parse(strOf(response.json(), "src") ?? "", `https://${domain}/`);
      const urls = fragment
        .select("img")
        .map((i) => i.absUrl("src"))
        .filter((u): u is string => u !== null && u.includes("/images/gallery/"));
      return requirePages(urls, chapter.url, domain);
    },
  };
});
