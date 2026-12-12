import {
  dates,
  defineSource,
  errors,
  http,
  html,
  text,
  type ChapterInput,
  type Element,
  type MangaInput,
  type PageInput,
  type SortOrder,
  type Tag,
  type Document,
} from "hondana";
import { get, isObject, strOf } from "../../lib/json";
import { attrOpt, tag, textOpt } from "../../lib/dom";
import { trimSpaces, uniqueBy } from "../../lib/text";
import { toAbsoluteUrl, urlEncode } from "../../lib/url";

const PAGE_SIZE = 24;
/** Derived from the slug: filter pages omit covers. */
const COVER_SUFFIX = "/cover/cover_250x350.jpg";
// English and French labels: installs of the French original use either.
const SELECT_STATE = "dt:contains(Status), dt:contains(Statut)";
const SELECT_TAG_ROW = "dt:contains(Categories), dt:contains(Catégories)";
const SELECT_AUTHOR_ROW = "dt:contains(Author), dt:contains(Auteur)";

function sortSlug(order: SortOrder): string {
  switch (order) {
    case "POPULARITY": return "views&asc=false";
    case "POPULARITY_ASC": return "views&asc=true";
    case "ALPHABETICAL_DESC": return "name&asc=false";
    default: return "name&asc=true";
  }
}

/** The `<dd>` after a label `<dt>`. */
function valueCell(doc: Document, label: string): Element | null {
  return doc.first(label)?.nextSibling() ?? null;
}

/** The value after the last `cat=` (the whole href when there is none). */
function catKey(href: string): string {
  const parts = href.split("cat=");
  return parts[parts.length - 1] ?? "";
}

/** My Manga Reader CMS: `/filterList` listings, a JSON autocomplete search. */
export default defineSource((ctx) => {
  const coverFor = (slug: string) => `https://${ctx.domain()}/uploads/manga/${slug}${COVER_SUFFIX}`;

  /** Every match in one response: `{"suggestions":[{"value": title, "data": slug}]}`. */
  async function search(query: string, offset: number): Promise<MangaInput[]> {
    if (offset !== 0) return [];
    const domain = ctx.domain();
    const json = await http.getJson(`https://${domain}/search?query=${urlEncode(query)}`);
    const suggestions = get(json, "suggestions");
    if (!Array.isArray(suggestions) || !suggestions.every(isObject)) {
      throw errors.parse(`Invalid search response from ${domain}`);
    }
    const seen = new Set<string>();
    const out: MangaInput[] = [];
    for (const item of suggestions) {
      const rawTitle = strOf(item, "value");
      const rawSlug = strOf(item, "data");
      if (rawTitle === undefined || rawSlug === undefined) continue;
      const title = trimSpaces(rawTitle);
      const slug = trimSpaces(rawSlug);
      if (title === "" || slug === "") continue;
      if (seen.has(slug)) continue;
      seen.add(slug);
      const href = `/manga/${slug}`;
      out.push({ url: href, title, publicUrl: toAbsoluteUrl(href, domain), coverUrl: coverFor(slug) });
    }
    return out;
  }

  function parseList(source: string, base: string): MangaInput[] {
    const doc = html.parse(source, base);
    const domain = ctx.domain();
    const out: MangaInput[] = [];
    for (const div of doc.select("div.manga-item, div.media")) {
      const a = div.first("a");
      const href = attrOpt(a, "href");
      if (a === null || href === undefined) continue;
      const title = textOpt(div.first("h3 a, h5.media-heading a")) ?? a.text();
      if (title === "") continue;
      const slug = text.lastPathSegment(href);
      const img = div.first("img")?.imageSrc();
      out.push({
        url: href,
        title,
        publicUrl: toAbsoluteUrl(href, domain),
        coverUrl: img == null ? coverFor(slug) : toAbsoluteUrl(img, domain),
      });
    }
    return out;
  }

  return {
    sortOrders: ["POPULARITY", "POPULARITY_ASC", "ALPHABETICAL", "ALPHABETICAL_DESC"],
    filterCapabilities: { isSearchSupported: true },
    listPageSize: PAGE_SIZE,

    async getList(offset, order, filter) {
      const query = filter.query === null || filter.query === undefined ? "" : trimSpaces(filter.query);
      if (query !== "") return search(query, offset);
      const page = Math.floor(offset / PAGE_SIZE) + 1;
      // `alpha` is a first-letter filter, not a search.
      let url = `https://${ctx.domain()}/filterList/?page=${page}&author=&tag=&alpha=`;
      url += `&cat=${filter.tags[0]?.id ?? ""}`;
      url += `&sortBy=${sortSlug(order)}`;
      return parseList(await http.getText(url), url);
    },

    async getDetails(manga) {
      const domain = ctx.domain();
      const doc = await http.getHtml(toAbsoluteUrl(manga.url, domain));

      const rows = doc.select("ul.chapters > li:not(.btn)").reverse();
      const chapters: ChapterInput[] = [];
      rows.forEach((li, i) => {
        const a = li.first("a");
        const href = attrOpt(a, "href");
        if (a === null || href === undefined) return;
        const dateText = textOpt(li.first("div.date-chapter-title-rtl"));
        chapters.push({
          url: href,
          name: textOpt(li.first("h5")) ?? textOpt(a) ?? `Chapter ${i + 1}`,
          number: i + 1,
          uploadDate: dateText === undefined ? 0 : dates.parse("dd MMM. yyyy", dateText),
        });
      });

      const tags: Tag[] = [];
      for (const a of valueCell(doc, SELECT_TAG_ROW)?.select("a") ?? []) {
        const key = catKey(a.attr("href"));
        const name = a.text();
        if (key === "" || name === "") continue;
        tags.push(tag(key, text.titleCase(name)));
      }

      const cover = doc.first("img.img-responsive")?.imageSrc();
      const stateLabel = textOpt(valueCell(doc, SELECT_STATE));
      return {
        url: manga.url,
        title: manga.title,
        coverUrl: cover == null ? undefined : toAbsoluteUrl(cover, domain),
        tags: uniqueBy(tags, (t) => t.id),
        state: stateLabel === undefined ? null : text.stateFromExactLabel(stateLabel),
        author: textOpt(valueCell(doc, SELECT_AUTHOR_ROW)),
        chapters,
        description: textOpt(doc.first("div.well")) ?? null,
      };
    },

    async getPages(chapter) {
      const domain = ctx.domain();
      const url = toAbsoluteUrl(chapter.url, domain);
      const doc = await http.getHtml(url);
      const seen = new Set<string>();
      const pages: PageInput[] = [];
      for (const img of doc.select("div#all img")) {
        const raw = img.imageSrc();
        if (raw === null) continue;
        const src = toAbsoluteUrl(raw.trim(), domain);
        if (seen.has(src)) continue;
        seen.add(src);
        pages.push({ url: src });
      }
      if (pages.length === 0) throw errors.parse(`No images for ${url}`);
      return pages;
    },

    async getFilterOptions() {
      const domain = ctx.domain();
      // Bare /filterList answers 500 on some installs, so it's only the fallback.
      let doc: Document;
      try {
        doc = await http.getHtml(`https://${domain}/manga-list`);
      } catch {
        doc = await http.getHtml(`https://${domain}/filterList`);
      }
      const tags: Tag[] = [];
      for (const a of doc.select("ul.list-category li a")) {
        const key = catKey(a.attr("href"));
        if (key !== "") tags.push(tag(key, text.titleCase(a.text())));
      }
      return { availableTags: uniqueBy(tags, (t) => t.id) };
    },
  };
});
