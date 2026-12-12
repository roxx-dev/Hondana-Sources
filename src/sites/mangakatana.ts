import {
  dates,
  defineSource,
  errors,
  html,
  http,
  text,
  type ChapterInput,
  type Element,
  type ListFilter,
  type MangaInput,
  type MangaState,
  type SortOrder,
  type Tag,
} from "hondana";
import { attrOpt, textOpt } from "../lib/dom";
import { queryText, uniqueBy } from "../lib/text";
import { toAbsoluteUrl, urlEncode } from "../lib/url";

/** The filtered listing's page size (unfiltered pages hold 54). */
const PAGE_SIZE = 20;
const STATES: MangaState[] = ["ONGOING", "FINISHED", "ABANDONED"];

/** ".../genre/action/page/2?x" → "action". */
function genreKey(href: string): string | null {
  const parts = href.split("/genre/");
  if (parts.length < 2) return null;
  const key = parts[1]!.split("/")[0]!.split("?")[0]!;
  return key === "" ? null : key;
}

/** Page URLs sit in a JS array with a random name, next to a decoy; the largest one wins. */
function bestPageList(scripts: string[]): string[] {
  let best: string[] = [];
  for (const js of scripts) {
    if (!js.includes("[")) continue;
    for (const caps of js.matchAll(/=\s*\[((?:\s*'[^']*'\s*,?)+)\]/g)) {
      const body = caps[1];
      if (body === undefined) continue;
      const urls = [...body.matchAll(/'(https?:\/\/[^']+)'/g)].map((c) => c[1]!);
      if (urls.length > best.length) best = urls;
    }
  }
  return best;
}

/** MangaKatana (mangakatana.com). */
export default defineSource((ctx) => {
  function manga(href: string, title: string, domain: string): MangaInput {
    return { url: href, title, publicUrl: toAbsoluteUrl(href, domain) };
  }

  /** The site now and then answers 200 with an empty body; a retry or two gets the page. */
  async function fetchText(url: string): Promise<string> {
    let body = await http.getText(url);
    for (let i = 0; i < 2; i++) {
      if (body.trim() !== "") break;
      body = await http.getText(url);
    }
    return body;
  }

  function tagsOf(parent: Element | null): Tag[] {
    if (!parent) return [];
    const tags: Tag[] = [];
    for (const a of parent.select("div.genres a")) {
      const key = genreKey(a.attr("href"));
      if (key === null) continue;
      tags.push({ id: key, title: text.titleCase(a.text()) });
    }
    return uniqueBy(tags, (t) => t.id);
  }

  function stateOf(el: Element | null | undefined): MangaState | null {
    return text.stateFromLabel(el ? el.text() : "");
  }

  function parseList(doc: { select(css: string): Element[] }): MangaInput[] {
    const domain = ctx.domain();
    const out: MangaInput[] = [];
    for (const item of doc.select("#book_list div.item")) {
      const titleLink = item.first("h3.title a");
      const a = titleLink ?? item.first("div.wrap_img a");
      if (!a) continue;
      const href = attrOpt(a, "href");
      if (href === undefined) continue;
      const title = textOpt(titleLink) ?? a.attr("title");
      if (title === "") continue;
      out.push({
        ...manga(href, title, domain),
        coverUrl: item.first("img")?.absUrl("src") ?? null,
        tags: tagsOf(item),
        state: stateOf(item.first("div.status")),
      });
    }
    return out;
  }

  /** An exact match redirects to the title page. */
  function singleResult(doc: ReturnType<typeof html.parse>, location: string): MangaInput | null {
    const book = doc.first("#single_book");
    if (!book) return null;
    const title = textOpt(book.first("h1.heading"));
    if (title === undefined) return null;
    const href = doc.meta("og:url") ?? location;
    return {
      ...manga(href, title, ctx.domain()),
      altTitle: textOpt(book.first("div.alt_name")),
      coverUrl: book.first("div.cover img")?.absUrl("src") ?? null,
      tags: tagsOf(book),
      state: stateOf(book.first("div.value.status")),
      author: textOpt(book.first("a.author")),
    };
  }

  return {
    sortOrders: ["UPDATED", "NEWEST", "POPULARITY", "ALPHABETICAL"],
    filterCapabilities: {
      isSearchSupported: true,
      isMultipleTagsSupported: true,
      isTagsExcludeSupported: true,
      isAuthorSupported: true,
      availableStates: STATES,
    },
    listPageSize: PAGE_SIZE,

    async getList(offset: number, order: SortOrder, filter: ListFilter) {
      const page = Math.floor(offset / PAGE_SIZE) + 1;
      const domain = ctx.domain();

      // Search goes by title or by author, never with the catalogue filters.
      const q = queryText(filter);
      const authorTrim = filter.author?.trim();
      const search: [string, string] | null = q !== undefined ? [q, "book_name"] : authorTrim ? [authorTrim, "author"] : null;
      if (search !== null) {
        // Single-page; page 2 repeats it.
        if (page !== 1) return [];
        const url = `https://${domain}/?search=${urlEncode(search[0])}&search_by=${search[1]}`;
        const body = await fetchText(url);
        const doc = html.parse(body, url);
        const single = singleResult(doc, url);
        if (single) return [single];
        return parseList(doc);
      }

      let url = `https://${domain}/manga`;
      if (page > 1) url += `/page/${page}`;
      let sort: string;
      switch (order) {
        case "NEWEST": sort = "new"; break;
        case "ALPHABETICAL": sort = "az"; break;
        case "POPULARITY": sort = "numc"; break; // chapter count, the site's stand-in for popularity
        default: sort = "latest";
      }
      url += `?filter=1&order=${sort}`;
      const join = (tags: Tag[]) => tags.map((t) => urlEncode(t.id)).join("_");
      if (filter.tags.length > 0) url += `&include=${join(filter.tags)}&include_mode=and`;
      if (filter.tagsExclude.length > 0) url += `&exclude=${join(filter.tagsExclude)}`;
      // One status at a time (the form's checkboxes act as radios).
      for (const s of filter.states) {
        const status = s === "ABANDONED" ? 0 : s === "ONGOING" ? 1 : s === "FINISHED" ? 2 : null;
        if (status !== null) {
          url += `&status=${status}`;
          break;
        }
      }
      const body = await fetchText(url);
      return parseList(html.parse(body, url));
    },

    async getDetails(manga) {
      const url = toAbsoluteUrl(manga.url, ctx.domain());
      const body = await fetchText(url);
      const doc = html.parse(body, url);
      const book = doc.first("#single_book");

      const rows = doc.select("div.chapters table tr").reverse();
      // Numbered by row position, including rows without a link.
      const chapters: ChapterInput[] = [];
      rows.forEach((row, i) => {
        const a = row.first("div.chapter a");
        if (!a) return;
        const href = attrOpt(a, "href");
        if (href === undefined) return;
        const when = textOpt(row.first("div.update_time"));
        chapters.push({
          url: href,
          name: textOpt(a) ?? `Chapter ${i + 1}`,
          number: i + 1,
          uploadDate: when === undefined ? 0 : dates.parse("MMM-dd-yyyy", when),
        });
      });

      const b = (css: string) => (book ? book.first(css) : null);
      const result: MangaInput = {
        url: manga.url,
        title: manga.title,
        tags: uniqueBy([...manga.tags, ...tagsOf(book)], (t) => t.id),
        chapters,
        description: textOpt(doc.first("div.summary p")),
      };
      // Fields left out keep the list values.
      const alt = textOpt(b("div.alt_name"));
      if (alt !== undefined) result.altTitle = alt;
      const cover = b("div.cover img")?.absUrl("src");
      if (cover) result.coverUrl = cover;
      const state = stateOf(b("div.value.status"));
      if (state !== null) result.state = state;
      const author = textOpt(b("a.author"));
      if (author !== undefined) result.author = author;
      return result;
    },

    async getPages(chapter) {
      const url = toAbsoluteUrl(chapter.url, ctx.domain());
      const body = await fetchText(url);
      const best = bestPageList(html.parse(body, url).scripts());
      if (best.length === 0) throw errors.parse("No page images found in chapter script");
      return best.map((u) => ({ url: u }));
    },

    async getFilterOptions() {
      const url = `https://${ctx.domain()}/manga`;
      const body = await fetchText(url);
      const doc = html.parse(body, url);
      const seen = new Set<string>();
      const tags: Tag[] = [];
      for (const item of doc.select("div.genres div.item")) {
        const input = item.first("input[name=include_genre_chk]");
        const key = input ? attrOpt(input, "value") : undefined;
        if (key === undefined || seen.has(key)) continue;
        seen.add(key);
        const name = textOpt(item.first("span.name")) ?? key.split("-").join(" ");
        tags.push({ id: key, title: text.titleCase(name) });
      }
      return { availableTags: tags, availableStates: STATES };
    },
  };
});
