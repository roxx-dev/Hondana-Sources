import {
  dates,
  defineSource,
  html,
  http,
  text,
  type ChapterInput,
  type ListFilter,
  type MangaInput,
  type SortOrder,
  type Tag,
} from "hondana";
import { attrOpt, textOpt } from "../lib/dom";
import { parseF32, queryText, uniqueBy } from "../lib/text";
import { toAbsoluteUrl, urlEncode, urlPath } from "../lib/url";

const PAGE_SIZE = 60;

/** Lowercase letters and digits only, to match a category's slug or name across the two forms. */
function normalised(s: string): string {
  return Array.from(s)
    .filter((c) => /[\p{L}\p{N}]/u.test(c))
    .join("")
    .toLowerCase();
}

function sortKey(order: SortOrder): string {
  switch (order) {
    case "UPDATED": return "latest";
    case "ALPHABETICAL": return "az";
    case "ALPHABETICAL_DESC": return "za";
    default: return "views";
  }
}

/** "#12" for numeric labels, the label itself otherwise, "Issue N" without one. */
function issueName(label: string | null, index: number): string {
  if (label !== null) return parseF32(label) !== undefined ? `#${label}` : label;
  return `Issue ${index + 1}`;
}

/** Trims `#` and spaces from both ends. */
function trimLabel(s: string): string {
  return s.replace(/^[# ]+|[# ]+$/g, "");
}

/**
 * readcomicsonline.ru (behind a browser check). Its genres are publisher categories
 * (`/comic-list/category/<slug>`, which sort and page like the full list); status filters and
 * search go through `/advanced-search`, which takes the category by number and lists A→Z only.
 */
export default defineSource((ctx) => {
  /** Advanced search's category options: (normalised name, number). */
  let categoryNumbers: [string, string][] | null = null;

  /** The advanced search's number for a category, matched by slug or name. */
  async function categoryNumber(tag: Tag): Promise<string> {
    if (categoryNumbers === null) {
      const doc = await http.getHtml(`https://${ctx.domain()}/advanced-search`);
      const options: [string, string][] = [];
      for (const o of doc.select("select[name=category] option")) {
        const number = attrOpt(o, "value");
        if (number !== undefined) options.push([normalised(o.text()), number]);
      }
      categoryNumbers = options;
    }
    const wanted = [normalised(tag.id), normalised(tag.title)];
    return categoryNumbers.find(([name]) => wanted.includes(name))?.[1] ?? "";
  }

  function manga(url: string, title: string, cover: string | null | undefined, domain: string): MangaInput {
    return {
      url,
      title,
      publicUrl: toAbsoluteUrl(url, domain),
      coverUrl: cover ? toAbsoluteUrl(cover, domain) : null,
    };
  }

  function parseSearch(doc: ReturnType<typeof html.parse>): MangaInput[] {
    const domain = ctx.domain();
    const out: MangaInput[] = [];
    for (const a of doc.select("div.grid > a.group")) {
      const href = urlPath(attrOpt(a, "href"));
      if (href === undefined || !href.startsWith("/comic/")) continue;
      const title = textOpt(a.first("p"));
      if (title === undefined) continue;
      out.push(manga(href, title, a.first("img")?.imageSrc(), domain));
    }
    return out;
  }

  function parseList(doc: ReturnType<typeof html.parse>): MangaInput[] {
    const domain = ctx.domain();
    const out: MangaInput[] = [];
    for (const card of doc.select("div.comic-list-layout .grid > .group")) {
      const a = card.first("a.block.text-sm.font-semibold");
      if (!a) continue;
      const href = urlPath(attrOpt(a, "href"));
      if (href === undefined) continue;
      const title = textOpt(a);
      if (title === undefined) continue;
      out.push(manga(href, title, card.first("img")?.imageSrc(), domain));
    }
    return out;
  }

  return {
    sortOrders: ["POPULARITY", "UPDATED", "ALPHABETICAL", "ALPHABETICAL_DESC"],
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      availableStates: ["ONGOING", "FINISHED"],
    },
    listPageSize: PAGE_SIZE,

    async getList(offset: number, order: SortOrder, filter: ListFilter) {
      const page = Math.floor(offset / PAGE_SIZE) + 1;
      const domain = ctx.domain();
      // One status at a time on the site; both selected is the same as none.
      const status = filter.states.length === 1 ? (filter.states[0] === "ONGOING" ? "1" : filter.states[0] === "FINISHED" ? "2" : "") : "";
      const q = queryText(filter);
      if (q !== undefined || status !== "") {
        const first = filter.tags[0];
        const category = first ? await categoryNumber(first) : "";
        const url = `https://${domain}/advanced-search?name=${urlEncode(q ?? "")}&status_id=${status}&type_id=&category=${category}&page=${page}`;
        return parseSearch(await http.getHtml(url));
      }
      const first = filter.tags[0];
      const path = first ? `comic-list/category/${first.id}` : "comic-list";
      const url = `https://${domain}/${path}?sort=${sortKey(order)}&page=${page}`;
      return parseList(await http.getHtml(url));
    },

    async getFilterOptions() {
      const doc = await http.getHtml(`https://${ctx.domain()}/comic-list`);
      const tags: Tag[] = [];
      for (const a of doc.select("a[href*=/comic-list/category/]")) {
        const path = urlPath(attrOpt(a, "href"));
        if (path === undefined) continue;
        const slug = text.lastPathSegment(path);
        const name = textOpt(a);
        if (name === undefined || slug === "") continue;
        tags.push({ id: slug, title: name });
      }
      return { availableTags: uniqueBy(tags, (t) => t.id) };
    },

    async getDetails(manga) {
      const url = toAbsoluteUrl(manga.url, ctx.domain());
      const doc = await http.getHtml(url);
      const domain = ctx.domain();
      const title = textOpt(doc.first("h1.text-2xl")) ?? manga.title;

      const tags: Tag[] = [];
      for (const a of doc.select("dl div:contains(Genres:) a")) {
        const name = textOpt(a);
        if (name === undefined) continue;
        // The category slug, so a details page's genre filters like the genre list's.
        const p = urlPath(attrOpt(a, "href"));
        const slug = p === undefined ? null : text.lastPathSegment(p);
        tags.push({ id: slug ? slug : name.toLowerCase(), title: name });
      }
      const authors: string[] = [];
      for (const a of doc.select("div:has(span:contains(Author:)) > a")) {
        const t = textOpt(a);
        if (t !== undefined) authors.push(t);
      }
      const description = textOpt(doc.first("h3:contains(Synopsis)")?.parent()?.parent()?.first("p"));

      const chapters: ChapterInput[] = [];
      doc
        .select(".overflow-hidden.border-ink-600 > a")
        .reverse()
        .forEach((a, index) => {
          const href = urlPath(attrOpt(a, "href"));
          if (href === undefined) return;
          const labelText = textOpt(a.first(".text-brand-400"));
          const label = labelText === undefined ? null : trimLabel(labelText);
          const dateText = textOpt(a.first(".text-slate-500"));
          chapters.push({
            url: href,
            name: issueName(label, index),
            number: (label === null ? undefined : parseF32(label)) ?? index + 1,
            uploadDate: dateText === undefined ? 0 : dates.parse("d MMM yyyy", dateText),
          });
        });

      const coverRaw = doc.first("img.w-full.rounded-xl")?.imageSrc();
      const cover = coverRaw ? toAbsoluteUrl(coverRaw, domain) : null;
      const stateText = textOpt(doc.first("div.flex.flex-wrap.gap-2 span.rounded-full"));
      const result: MangaInput = {
        url: manga.url,
        title,
        tags: uniqueBy(tags, (t) => t.id),
        state: stateText === undefined ? null : text.stateFromLabel(stateText),
        author: authors.length === 0 ? null : authors.join(", "),
        chapters,
        description,
        largeCoverUrl: cover,
      };
      if (cover && !manga.coverUrl) result.coverUrl = cover;
      return result;
    },

    async getPages(chapter) {
      const domain = ctx.domain();
      const doc = await http.getHtml(toAbsoluteUrl(chapter.url, domain));
      const pages = [];
      for (const img of doc.select("#reader-all img")) {
        const src = img.imageSrc();
        if (src) pages.push({ url: toAbsoluteUrl(src, domain) });
      }
      return pages;
    },
  };
});
