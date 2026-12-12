import {
  dates,
  defineSource,
  html,
  http,
  text,
  type ContentType,
  type Document,
  type ListFilter,
  type MangaInput,
  type MangaState,
  type SortOrder,
  type Tag,
} from "hondana";
import { joinAll } from "../lib/async";
import { noImages } from "../lib/chapters";
import { attrOpt, textOpt } from "../lib/dom";
import { queryText, trimSpaces, uniqueBy } from "../lib/text";
import { toAbsoluteUrl, urlEncode } from "../lib/url";

/** Weeb Central: htmx fragments for search, the full chapter list and the reader's images. */

const PAGE_SIZE = 32;
const STATES: MangaState[] = ["ONGOING", "FINISHED", "PAUSED", "ABANDONED"];
const TYPES: ContentType[] = ["MANGA", "MANHWA", "MANHUA", "COMICS"];

function statusLabel(state: MangaState): string | undefined {
  switch (state) {
    case "ONGOING": return "Ongoing";
    case "FINISHED": return "Complete";
    case "PAUSED": return "Hiatus";
    case "ABANDONED": return "Canceled";
    default: return undefined;
  }
}

/** OEL ("original English language") is listed as comics. */
function typeLabel(t: ContentType): string | undefined {
  switch (t) {
    case "MANGA": return "Manga";
    case "MANHWA": return "Manhwa";
    case "MANHUA": return "Manhua";
    case "COMICS": return "OEL";
    default: return undefined;
  }
}

/** `<li><strong>Label: </strong> value</li>` */
function metaValue(doc: Document, label: string): string | null {
  for (const li of doc.select("li")) {
    const strong = li.first("strong");
    if (!strong) continue;
    const strongText = strong.text();
    if (!strongText.startsWith(label)) continue;
    const value = trimSpaces(li.text().split(strongText).join(""));
    return value === "" ? null : value;
  }
  return null;
}

export default defineSource((ctx) => {
  function listUrl(offset: number, order: SortOrder, filter: ListFilter): string {
    const query = queryText(filter) ?? "";
    let sort: string;
    let ascending: boolean;
    switch (order) {
      case "UPDATED": [sort, ascending] = ["Latest Updates", false]; break;
      case "UPDATED_ASC": [sort, ascending] = ["Latest Updates", true]; break;
      case "NEWEST": [sort, ascending] = ["Recently Added", false]; break;
      case "NEWEST_ASC": [sort, ascending] = ["Recently Added", true]; break;
      case "ALPHABETICAL": [sort, ascending] = ["Alphabet", true]; break;
      case "ALPHABETICAL_DESC": [sort, ascending] = ["Alphabet", false]; break;
      case "POPULARITY_ASC": [sort, ascending] = ["Popularity", true]; break;
      case "RELEVANCE":
        [sort, ascending] = query !== "" ? ["Best Match", false] : ["Popularity", false];
        break;
      default: [sort, ascending] = ["Popularity", false];
    }
    // The author must match the site's spelling exactly ("ODA Eiichiro"), as details show it.
    const author = trimSpaces(filter.author ?? "");
    let url =
      `https://${ctx.domain()}/search/data?limit=${PAGE_SIZE}&offset=${offset}` +
      `&author=${urlEncode(author)}` +
      "&official=Any&anime=Any&adult=Any&display_mode=Full%20Display" +
      `&sort=${urlEncode(sort)}&order=${ascending ? "Ascending" : "Descending"}` +
      `&text=${urlEncode(query)}`;
    for (const tag of filter.tags) url += `&included_tag=${urlEncode(tag.id)}`;
    for (const tag of filter.tagsExclude) url += `&excluded_tag=${urlEncode(tag.id)}`;
    for (const s of filter.states) {
      const label = statusLabel(s);
      if (label !== undefined) url += `&included_status=${label}`;
    }
    for (const t of filter.contentTypes) {
      const label = typeLabel(t);
      if (label !== undefined) url += `&included_type=${label}`;
    }
    return url;
  }

  // The details page ships only the newest few chapters.
  function chapterListUrl(seriesUrl: string): string {
    const domain = ctx.domain();
    const absolute = toAbsoluteUrl(seriesUrl, domain);
    const parts = absolute.split("/series/");
    const id = (parts[parts.length - 1] ?? "").split("/")[0] ?? "";
    if (id === "") return absolute;
    return `https://${domain}/series/${id}/full-chapter-list`;
  }

  return {
    sortOrders: [
      "POPULARITY", "POPULARITY_ASC", "UPDATED", "UPDATED_ASC",
      "NEWEST", "NEWEST_ASC", "ALPHABETICAL", "ALPHABETICAL_DESC",
    ],
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      isMultipleTagsSupported: true,
      isTagsExcludeSupported: true,
      isAuthorSupported: true,
      availableStates: STATES,
      availableContentTypes: TYPES,
    },
    listPageSize: PAGE_SIZE,

    async getList(offset, order, filter) {
      const url = listUrl(offset, order, filter);
      const doc = html.parse(await http.getText(url), url);
      const domain = ctx.domain();
      const out: MangaInput[] = [];
      for (const article of doc.select("article")) {
        const link = article.first("a.line-clamp-1");
        const href = attrOpt(link, "href");
        const title = textOpt(link);
        if (href === undefined || title === undefined) continue;
        out.push({
          url: href,
          title,
          publicUrl: toAbsoluteUrl(href, domain),
          // <source>s only carry srcset.
          coverUrl: article.first("img")?.absUrl("src") ?? null,
        });
      }
      return out;
    },

    async getDetails(manga) {
      const detailsUrl = toAbsoluteUrl(manga.url, ctx.domain());
      const chaptersUrl = chapterListUrl(manga.url);
      const [page, chapterPage] = await joinAll([http.getText(detailsUrl), http.getText(chaptersUrl)]);
      const doc = html.parse(page!, detailsUrl);
      const chapterDoc = html.parse(chapterPage!, chaptersUrl);

      const tags: Tag[] = [...manga.tags];
      for (const a of doc.select("a[href*='included_tag=']")) {
        const t = textOpt(a);
        if (t !== undefined) tags.push({ id: t, title: t });
      }
      const links = chapterDoc.select("a[href*='/chapters/']").reverse();
      const chapters = links.flatMap((a, i) => {
        const href = attrOpt(a, "href");
        if (href === undefined) return [];
        const name = textOpt(a.first("span.grow span")) ?? a.text();
        return [
          {
            url: href,
            name: name === "" ? `Chapter ${i + 1}` : name,
            number: i + 1,
            uploadDate: dates.parseIso(attrOpt(a.first("time"), "datetime")),
          },
        ];
      });

      const out: MangaInput = {
        url: manga.url,
        title: textOpt(doc.first("h1")) ?? manga.title,
        isNsfw: metaValue(doc, "Adult Content")?.toLowerCase() === "yes",
        tags: uniqueBy(tags, (t) => t.id),
        state: text.stateFromLabel(metaValue(doc, "Status") ?? ""),
        chapters,
        description: textOpt(doc.first("p.whitespace-pre-wrap")),
      };
      const cover = doc.first("picture img")?.absUrl("src");
      if (cover) out.coverUrl = cover;
      const author = metaValue(doc, "Author(s)");
      if (author !== null) out.author = author;
      return out;
    },

    async getPages(chapter) {
      const domain = ctx.domain();
      const rest = chapter.url.split("/chapters/");
      const id = (rest[rest.length - 1] ?? "").split("/")[0] ?? "";
      const url = `https://${domain}/chapters/${id}/images?is_prev=False&current_page=1&reading_style=long_strip`;
      const doc = html.parse(await http.getText(url), url);
      const pages = doc
        .select("img")
        .map((i) => i.absUrl("src"))
        .filter((u): u is string => u !== null);
      if (pages.length === 0) throw noImages(chapter.url, domain);
      return pages.map((u) => ({ url: u }));
    },

    async getFilterOptions() {
      const url = `https://${ctx.domain()}/search`;
      const doc = html.parse(await http.getText(url), url);
      // The hidden "-value" input carries the tag name; the checkbox only 0/1.
      const names = doc
        .select("input[id^='tag-']")
        .filter((i) => i.attr("id").endsWith("-value"))
        .map((i) => attrOpt(i, "value"))
        .filter((v): v is string => v !== undefined);
      const tags = uniqueBy(names, (n) => n).map((n) => ({ id: n, title: n }));
      return { availableTags: tags, availableStates: STATES, availableContentTypes: TYPES };
    },
  };
});
