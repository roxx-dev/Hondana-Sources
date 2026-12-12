import {
  defineSource,
  html,
  http,
  text,
  type ContentType,
  type Document,
  type ListFilter,
  type MangaInput,
  type MangaState,
  type Tag,
} from "hondana";
import { noImages } from "../lib/chapters";
import { attrOpt, textOpt } from "../lib/dom";
import { queryText, uniqueBy } from "../lib/text";
import { toAbsoluteUrl, urlEncode } from "../lib/url";

/** Mangapill (mangapill.com). */

const PAGE_SIZE = 50;
const STATES: MangaState[] = ["ONGOING", "FINISHED", "PAUSED", "ABANDONED", "UPCOMING"];
const TYPES: ContentType[] = ["MANGA", "MANHUA", "COMICS"];

function statusSlug(state: MangaState): string {
  switch (state) {
    case "FINISHED": return "finished";
    case "PAUSED": return "on hiatus";
    case "ABANDONED": return "discontinued";
    case "UPCOMING": return "not yet published";
    default: return "publishing";
  }
}

/** The search form's single `type` select ("oel": original English-language comics). */
function typeSlug(kind: ContentType): string | undefined {
  switch (kind) {
    case "MANGA": return "manga";
    case "MANHUA": return "manhua";
    case "COMICS": return "oel";
    default: return undefined;
  }
}

function labelledValue(doc: Document, label: string): string | undefined {
  for (const l of doc.select("label")) {
    if (l.text() === label) {
      const value = l.nextSibling();
      if (value) return textOpt(value);
    }
  }
  return undefined;
}

/** Each card links twice (cover, then title); merged by href into (href, title, cover). */
function mergeCards(doc: Document): { href: string; title: string; cover: string | null }[] {
  const order: string[] = [];
  const titles = new Map<string, string>();
  const covers = new Map<string, string>();
  for (const a of doc.select("a[href^='/manga/']")) {
    const href = attrOpt(a, "href");
    if (href === undefined) continue;
    if (!titles.has(href) && !covers.has(href)) order.push(href);
    const t = a.text().trim();
    if (t !== "" && !titles.has(href)) titles.set(href, t);
    if (!covers.has(href)) {
      const img = a.first("img");
      const src = img ? (img.absUrl("data-src") ?? img.absUrl("src")) : null;
      if (src !== null) covers.set(href, src);
    }
  }
  const out: { href: string; title: string; cover: string | null }[] = [];
  for (const href of order) {
    const title = titles.get(href);
    if (title === undefined) continue;
    out.push({ href, title, cover: covers.get(href) ?? null });
  }
  return out;
}

export default defineSource((ctx) => {
  function listUrl(offset: number, filter: ListFilter): string {
    let url = `https://${ctx.domain()}/search?page=${Math.floor(offset / PAGE_SIZE) + 1}`;
    const query = queryText(filter);
    if (query !== undefined) url += `&q=${urlEncode(query)}`;
    for (const tag of filter.tags) url += `&genre=${urlEncode(tag.id)}`;
    const kind = filter.contentTypes.map(typeSlug).find((s) => s !== undefined);
    if (kind !== undefined) url += `&type=${kind}`;
    const state = filter.states[0];
    if (state !== undefined) url += `&status=${urlEncode(statusSlug(state))}`;
    return url;
  }

  /** The 120 newest chapters, one card each; the cover sits in the chapter link. */
  function parseRecent(doc: Document): MangaInput[] {
    const domain = ctx.domain();
    const items: MangaInput[] = [];
    for (const card of doc.select("div.grid > div")) {
      const a = card.first("a[href^='/manga/']");
      const href = attrOpt(a, "href");
      if (!a || href === undefined) continue;
      const title = textOpt(a);
      if (title === undefined) continue;
      const img = card.first("img");
      items.push({
        url: href,
        title,
        publicUrl: toAbsoluteUrl(href, domain),
        coverUrl: img ? (img.absUrl("data-src") ?? img.absUrl("src")) : null,
      });
    }
    return uniqueBy(items, (m) => m.url);
  }

  return {
    sortOrders: ["UPDATED"],
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      isMultipleTagsSupported: true,
      availableStates: STATES,
      availableContentTypes: TYPES,
    },
    listPageSize: PAGE_SIZE,

    async getList(offset, _order, filter) {
      // Search needs a facet; unfiltered, the site's own listing is its newest chapters (one page).
      const unfiltered =
        queryText(filter) === undefined &&
        filter.tags.length === 0 &&
        filter.states.length === 0 &&
        !filter.contentTypes.some((t) => typeSlug(t) !== undefined);
      if (unfiltered) {
        if (offset > 0) return [];
        const url = `https://${ctx.domain()}/chapters`;
        return parseRecent(html.parse(await http.getText(url), url));
      }
      const url = listUrl(offset, filter);
      const doc = html.parse(await http.getText(url), url);
      const domain = ctx.domain();
      return mergeCards(doc).map(({ href, title, cover }) => ({
        url: href,
        title,
        publicUrl: toAbsoluteUrl(href, domain),
        coverUrl: cover,
      }));
    },

    async getDetails(manga) {
      const url = toAbsoluteUrl(manga.url, ctx.domain());
      const doc = html.parse(await http.getText(url), url);

      const tags: Tag[] = [...manga.tags];
      for (const a of doc.select("a[href*='genre=']")) {
        const name = a.text().trim();
        if (name !== "") tags.push({ id: name, title: name });
      }

      const links = doc.select("a[href^='/chapters/']").reverse();
      const chapters = links.flatMap((a, i) => {
        const href = attrOpt(a, "href");
        // The site publishes no chapter dates.
        return href === undefined ? [] : [{ url: href, name: textOpt(a) ?? `Chapter ${i + 1}`, number: i + 1 }];
      });

      const out: MangaInput = {
        url: manga.url,
        title: textOpt(doc.first("h1")) ?? manga.title,
        tags: uniqueBy(tags, (t) => t.id),
        state: text.stateFromLabel(labelledValue(doc, "Status") ?? ""),
        chapters,
        description: textOpt(doc.first("p.text--secondary")),
      };
      const cover = doc.first("img[data-src]")?.absUrl("data-src");
      if (cover) out.coverUrl = cover;
      return out;
    },

    async getPages(chapter) {
      const domain = ctx.domain();
      const url = toAbsoluteUrl(chapter.url, domain);
      const doc = html.parse(await http.getText(url), url);
      const pages = doc
        .select("img.js-page")
        .map((i) => i.absUrl("data-src") ?? i.absUrl("src"))
        .filter((u): u is string => u !== null);
      if (pages.length === 0) throw noImages(chapter.url, domain);
      return pages.map((u) => ({ url: u }));
    },

    async getFilterOptions() {
      const url = `https://${ctx.domain()}/search?q=a`;
      const doc = html.parse(await http.getText(url), url);
      const values = doc
        .select("input[name='genre']")
        .map((i) => i.attr("value"))
        .filter((v) => v !== "");
      const tags = uniqueBy(values, (v) => v).map((v) => ({ id: v, title: v }));
      return { availableTags: tags, availableStates: STATES, availableContentTypes: TYPES };
    },
  };
});
