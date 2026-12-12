import {
  dates,
  defineSource,
  errors,
  html,
  http,
  type ChapterInput,
  type Document,
  type Element,
  type FilterOptions,
  type MangaInput,
  type PageInput,
  type Tag,
} from "hondana";
import { PAGE_FETCH_LIMIT, settleAll, settleChunked, unwrap } from "../lib/async";
import { nonEmpty, parseF32, uniqueBy } from "../lib/text";
import { toAbsoluteUrl, urlEncode } from "../lib/url";

/**
 * Comic Book Plus: public-domain comics. A series is a category (`/?cid=N`), each book (`/?dlid=N`)
 * a chapter. The site has no search, so search filters the sections' title index; genres are the
 * site's categories (`/?cbplus=horror`), read whole and combined locally. Pages after the cover
 * carry the day's viewer token from `/vt.php`, as the site's reader requests them.
 */

const PAGE_SIZE = 30;

/** The comic sections; the rest of the archive is prose, radio and non-English books. */
const SECTIONS: [string, string][] = [
  ["1507", "Comic Books"],
  ["6", "Comic Strips"],
];

const PUBLISHER_COUNT = /\s*\(\d+\)$/;
const OG_PUBLISHER = /\(([^)]+)\)$/;
const ISSUE_NUMBER = /(\d+(?:\.\d+)?)\s*$/;
const COMIC_LOC = /comicloc\s*=\s*"([^"]+)"/;
const COMIC_NUM_PAGES = /comicnumpages\s*=\s*(\d+)/;
const WEBSITE = /website\s*=\s*((?:"[^"]*"\s*\+?\s*)+);/;
const WEBSITE_JOIN = /"\s*\+\s*"/g;
const CATEGORY_PAGE = /_l_n_(\d+)/;

const LATEST_TTL_MS = 600_000;

interface Book {
  url: string;
  name: string;
  cover: string;
  added: number | undefined;
}

const textOpt = (e: Element | null | undefined): string | undefined => {
  const t = e?.text() ?? "";
  return t === "" ? undefined : t;
};
const attrOpt = (e: Element | null | undefined, name: string): string | undefined => {
  const v = e?.attr(name) ?? "";
  return v === "" ? undefined : v;
};
const capture = (re: RegExp, s: string): string | undefined => re.exec(s)?.[1];

function issueNumber(name: string): number | undefined {
  const m = ISSUE_NUMBER.exec(name);
  return m ? parseF32(m[0].trim()) : undefined;
}

/**
 * By cover date where both are known and differ, then issue number, then page order. That comparison
 * isn't a total order, so this is a stable insertion sort with the same "less than".
 */
function orderBooks(books: Book[]): Book[] {
  type Item = { index: number; number: number | undefined; book: Book };
  const less = (a: Item, b: Item): boolean => {
    if (a.book.cover !== b.book.cover && a.book.cover !== "" && b.book.cover !== "") {
      return a.book.cover < b.book.cover;
    }
    if (a.number !== undefined && b.number !== undefined && a.number !== b.number) return a.number < b.number;
    return a.index < b.index;
  };
  const items: Item[] = books.map((book, index) => ({ index, number: issueNumber(book.name), book }));
  for (let i = 1; i < items.length; i++) {
    let j = i;
    while (j > 0 && less(items[j] as Item, items[j - 1] as Item)) {
      const t = items[j] as Item;
      items[j] = items[j - 1] as Item;
      items[j - 1] = t;
      j -= 1;
    }
  }
  return items.map((i) => i.book);
}

export default defineSource((ctx) => {
  /** Latest-uploads pages by site page, each with when it was read. */
  const latestCache = new Map<number, { at: number; series: MangaInput[] }>();
  /** Every series in a section or category, read once per launch. */
  const indexCache = new Map<string, MangaInput[]>();

  function manga(href: string, title: string, cover: string | undefined, domain: string): MangaInput {
    return { url: href, title, publicUrl: toAbsoluteUrl(href, domain), coverUrl: cover ?? null };
  }

  /**
   * Newest uploads reduced to their series. Whole runs land at once, so each list page reads on
   * through site pages until it has series no earlier page showed.
   */
  async function latestSeries(page: number): Promise<MangaInput[]> {
    const seen = new Set<string>();
    let sitePage = 0;
    let result: MangaInput[] = [];
    for (let n = 1; n <= page; n++) {
      result = [];
      while (result.length === 0) {
        if (sitePage >= 200) return [];
        const books = await latestUploads(sitePage);
        sitePage += 1;
        if (books.length === 0) return [];
        result = books.filter((m) => {
          if (seen.has(m.url)) return false;
          seen.add(m.url);
          return true;
        });
      }
    }
    return result;
  }

  async function latestUploads(sitePage: number): Promise<MangaInput[]> {
    const cached = latestCache.get(sitePage);
    if (cached !== undefined && Date.now() - cached.at < LATEST_TTL_MS) return cached.series;
    const domain = ctx.domain();
    const url = `https://${domain}/?cbplus=latestuploads_l_s_${sitePage}`;
    const page = await http.getText(url);
    const doc = html.parse(page, url);
    const seen = new Set<string>();
    const series: MangaInput[] = [];
    for (const block of doc.select("div.cbpLtableleft, div.cbpLtableright")) {
      const titleRow = block.select("tr").find((tr) => tr.first("td.x")?.text().startsWith("Title") === true);
      if (titleRow === undefined) continue;
      const a = titleRow.first("td.y a[href*=cid=]");
      const href = attrOpt(a, "href");
      if (href === undefined) continue;
      if (seen.has(href)) continue;
      seen.add(href);
      const title = textOpt(a);
      if (title === undefined) continue;
      const cover = block.first("meta[itemprop=thumbnailUrl]")?.attr("content");
      series.push(manga(href, title, nonEmpty(cover), domain));
    }
    latestCache.set(sitePage, { at: Date.now(), series });
    return series;
  }

  /** Every series in a section, read once per launch. */
  async function index(section: string): Promise<MangaInput[]> {
    const cached = indexCache.get(section);
    if (cached !== undefined) return cached;
    const domain = ctx.domain();
    const url = `https://${domain}/?cid=${section}`;
    const page = await http.getText(url);
    const doc = html.parse(page, url);
    const seen = new Set<string>();
    const titles: MangaInput[] = [];
    for (const block of doc.select("h2.cathead + table.f")) {
      const rows = block.select("tr");
      const list = rows.find((r) => r.first("td.d")?.text() === "Titles:");
      if (list !== undefined) {
        // A publisher: "Name (books)" links.
        for (const a of list.select("td.e a[href*=cid=]")) {
          const href = attrOpt(a, "href");
          if (href === undefined) continue;
          if (seen.has(href)) continue;
          seen.add(href);
          const label = textOpt(a);
          if (label === undefined) continue;
          titles.push(manga(href, label.replace(PUBLISHER_COUNT, ""), undefined, domain));
        }
      } else {
        const a = block.first("span[itemprop=name] a[href*=cid=]");
        const href = attrOpt(a, "href");
        if (href === undefined || seen.has(href)) continue;
        seen.add(href);
        const title = textOpt(a);
        if (title === undefined) continue;
        const cover = block.first("img.thumb")?.absUrl("src") ?? undefined;
        titles.push(manga(href, title, cover, domain));
      }
    }
    if (titles.length > 0) indexCache.set(section, titles);
    return titles;
  }

  /** A section (numeric id) or a category (slug): every series in it. */
  const titles = (tag: string): Promise<MangaInput[]> => (/^\d*$/.test(tag) ? index(tag) : category(tag));

  /** A category's series, alphabetical, 50 to a site page; read once per launch. */
  async function category(slug: string): Promise<MangaInput[]> {
    const cached = indexCache.get(slug);
    if (cached !== undefined) return cached;
    const domain = ctx.domain();
    const pageUrl = (n: number) => `https://${domain}/?cbplus=${slug}_l_n_${n}`;
    const [firstTitles, last] = await categoryPage(pageUrl(0));
    const all = [...firstTitles];
    const urls: string[] = [];
    for (let n = 1; n <= Math.min(last, 100); n++) urls.push(pageUrl(n));
    const results = await settleChunked(
      urls.map((u) => () => categoryPage(u)),
      PAGE_FETCH_LIMIT,
    );
    for (const r of results) all.push(...unwrap(r)[0]);
    const seen = new Set<string>();
    const unique = all.filter((m) => {
      if (seen.has(m.url)) return false;
      seen.add(m.url);
      return true;
    });
    if (unique.length > 0) indexCache.set(slug, unique);
    return unique;
  }

  /** One category page's series and the highest page number it links to. */
  async function categoryPage(url: string): Promise<[MangaInput[], number]> {
    const page = await http.getText(url);
    const doc = html.parse(page, url);
    const domain = ctx.domain();
    const found: MangaInput[] = [];
    for (const table of doc.select("table.a")) {
      const a = table.first("td.w a.ya[href*=cid=]");
      const href = attrOpt(a, "href");
      const title = textOpt(a);
      if (href === undefined || title === undefined) continue;
      const cover = table.first("td.v img")?.absUrl("src") ?? undefined;
      found.push(manga(href, title, cover, domain));
    }
    let last = 0;
    for (const a of doc.select("a[href*=_l_n_]")) {
      const n = capture(CATEGORY_PAGE, a.attr("href"));
      if (n !== undefined && Number(n) > last) last = Number(n);
    }
    return [found, last];
  }

  return {
    sortOrders: ["UPDATED", "ALPHABETICAL"],
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      isMultipleTagsSupported: true,
      isTagsExcludeSupported: true,
    },
    listPageSize: PAGE_SIZE,

    async getList(offset, order, filter) {
      const query = (filter.query ?? "").trim().toLowerCase();
      const filtered = filter.tags.length > 0 || filter.tagsExclude.length > 0;

      if (query === "" && !filtered && order !== "ALPHABETICAL") {
        return latestSeries(Math.floor(offset / PAGE_SIZE) + 1);
      }

      // One tag's series, narrowed by the others (AND) and the excluded ones. Categories go
      // first: their entries carry covers, a section's publisher links don't.
      const tags: Tag[] = [...filter.tags];
      const isNumeric = (t: Tag) => /^\d*$/.test(t.id);
      tags.sort((a, b) => Number(isNumeric(a)) - Number(isNumeric(b)));
      // Every list at once: the base one, then the other tags' and the excluded ones'.
      const base = async (): Promise<MangaInput[]> => {
        const head = tags[0];
        if (head !== undefined) return titles(head.id);
        const sections = await settleAll(SECTIONS.map(([id]) => index(id)));
        const all: MangaInput[] = [];
        for (const s of sections) all.push(...unwrap(s));
        return all;
      };
      const narrowingTags = [...tags.slice(1), ...filter.tagsExclude];
      const [baseResult, ...narrowing] = await settleAll<MangaInput[]>([base(), ...narrowingTags.map((t) => titles(t.id))]);
      let result = unwrap(baseResult as NonNullable<typeof baseResult>);
      const kept = Math.max(tags.length - 1, 0);
      narrowing.forEach((settled, i) => {
        const urls = new Set(unwrap(settled).map((m) => m.url));
        result = result.filter((m) => urls.has(m.url) === i < kept);
      });
      if (query !== "") result = result.filter((m) => m.title.toLowerCase().includes(query));
      // Case-insensitive title order.
      const keyed = result.map((m) => ({ key: m.title.toLowerCase(), m }));
      keyed.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
      const sorted = keyed.map((k) => k.m);
      if (offset >= sorted.length) return [];
      return sorted.slice(offset, Math.min(offset + PAGE_SIZE, sorted.length));
    },

    async getDetails(manga) {
      const url = toAbsoluteUrl(manga.url, ctx.domain());
      const page = await http.getText(url);
      const doc: Document = html.parse(page, url);

      const seen = new Set<string>();
      const books: Book[] = [];
      for (const row of doc.select("tr.overrow")) {
        const a = row.first("a[itemprop=url][href*=dlid=]") ?? row.first("a[href*=dlid=]");
        const href = attrOpt(a, "href");
        if (a === null || href === undefined) continue;
        if (seen.has(href)) continue;
        seen.add(href);
        const name = textOpt(row.first("span[itemprop=name]")) ?? textOpt(a) ?? "";
        const cover = row.first("time")?.attr("datetime") ?? "";
        let added: number | undefined;
        for (const td of row.select("td.r")) {
          const parsed = dates.parse("MMM d, yyyy", td.text());
          if (parsed !== 0) {
            added = parsed;
            break;
          }
        }
        books.push({ url: href, name, cover, added });
      }
      // By cover date where known, then issue number.
      const ordered = orderBooks(books);
      const chapters: ChapterInput[] = ordered.map((book, index) => ({
        url: book.url,
        name: nonEmpty(book.name) ?? `Issue ${index + 1}`,
        number: index + 1,
        uploadDate: book.added ?? 0,
      }));

      const title = textOpt(doc.first("h1.sectionh1")) ?? manga.title;
      const ogTitle = doc.first("meta[property=og:title]")?.attr("content") ?? "";
      // "Crime Must Pay the Penalty (Ace Magazines)" → the publisher.
      const publisher = capture(OG_PUBLISHER, ogTitle);
      const cover = nonEmpty(doc.first("meta[itemprop=image]")?.attr("content"));
      return {
        url: manga.url,
        title,
        ...(cover !== undefined ? { coverUrl: cover } : {}),
        author: publisher ?? null,
        chapters,
        description: nonEmpty(doc.first("meta[property=og:description]")?.attr("content")) ?? null,
      };
    },

    async getPages(chapter) {
      const domain = ctx.domain();
      const issueUrl = toAbsoluteUrl(chapter.url, domain);
      const page = await http.getText(issueUrl);
      const location = capture(COMIC_LOC, page);
      const countText = capture(COMIC_NUM_PAGES, page);
      const count = countText === undefined ? 0 : Number(countText);
      if (location === undefined || !(count > 0)) return [];
      // The image host, split up: `website="ht"+"tps://box01.comicbookplus."+"com/"`.
      const websiteRaw = capture(WEBSITE, page);
      const website =
        websiteRaw === undefined
          ? `https://${domain}/`
          : websiteRaw.replace(WEBSITE_JOIN, "").replace(/^["\s]+|["\s]+$/g, "");

      let token = "";
      const parts = location.split("/");
      const hash = parts[parts.length - 1] ?? "";
      if (count > 1 && hash !== "") {
        const response = await http.get(`https://${domain}/vt.php?h=${urlEncode(hash)}`, { Referer: issueUrl });
        try {
          const json = response.json();
          if (typeof json?.e === "string" && typeof json?.s === "string") token = `?e=${json.e}&s=${json.s}`;
        } catch {
          // Not JSON: no token.
        }
      }
      const base = website.endsWith("/") ? website : website + "/";
      const pages: PageInput[] = [];
      for (let index = 0; index < count; index++) {
        pages.push({ url: `${base}${location}/${index}.jpg${index > 0 ? token : ""}` });
      }
      return pages;
    },

    async getFilterOptions(): Promise<FilterOptions> {
      const tags: Tag[] = SECTIONS.map(([id, title]) => ({ id, title }));
      const url = `https://${ctx.domain()}/?cbplus=categories`;
      const page = await http.getText(url);
      const doc = html.parse(page, url);
      for (const a of doc.select("a.ya[href^=/?cbplus=]")) {
        const slug = a.attr("href").replace(/^(\/\?cbplus=)+/, "");
        if (slug === "" || !/^[A-Za-z0-9]+$/.test(slug)) continue;
        const title = textOpt(a);
        if (title !== undefined) tags.push({ id: slug, title });
      }
      return { availableTags: uniqueBy(tags, (t) => t.id) };
    },
  };
});
