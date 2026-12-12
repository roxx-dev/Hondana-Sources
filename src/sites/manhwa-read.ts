import {
  dates,
  defineSource,
  errors,
  http,
  text,
  type ChapterInput,
  type Document,
  type Element,
  type MangaInput,
  type Tag,
} from "hondana";
import { get, isObject, strOf } from "../lib/json";
import {
  fetchDoc,
  parseJsonBytes,
  queryText,
  strictBase64Decode,
  toAbsoluteUrl,
  uniqueBy,
  urlEncode,
} from "../lib/sites5-util";

/**
 * manhwaread.com: a WordPress theme whose reader carries its page list as base64 JSON in
 * `var chapterData`.
 */
const PAGE_SIZE = 24;

/** A genre label as the site's slug: lower-cased, spaces to dashes, only letters, digits and dashes. */
function genreSlug(name: string): string {
  return name.toLowerCase().split(" ").join("-").replace(/[^\p{Alphabetic}\p{N}-]/gu, "");
}

/** First `{`…`}` after `var chapterData`: the base64 payload has no braces. */
function chapterDataObject(source: string): Record<string, unknown> | null {
  const marker = source.indexOf("var chapterData");
  if (marker < 0) return null;
  const start = marker + "var chapterData".length;
  const open = source.indexOf("{", start);
  if (open < 0) return null;
  const close = source.indexOf("}", open + 1);
  if (close < 0) return null;
  try {
    const parsed: unknown = JSON.parse(source.slice(open, close + 1));
    return isObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** The page URLs in a reader's `chapterData`. */
function readerPages(source: string): string[] | null {
  const object = chapterDataObject(source);
  if (object === null) return null;
  const encoded = object["data"];
  const base = object["base"];
  if (typeof encoded !== "string" || typeof base !== "string") return null;
  const bytes = strictBase64Decode(encoded);
  if (bytes === null) return null;
  const entries = parseJsonBytes(bytes);
  if (!Array.isArray(entries) || !entries.every(isObject)) return null;
  const root = base.replace(/^\/+|\/+$/g, "");
  const out: string[] = [];
  for (const e of entries) {
    const src = strOf(e, "src");
    if (src !== undefined) out.push(`${root}/${src}`);
  }
  return out;
}

function textOpt(e: Element | null | undefined): string | undefined {
  const t = e?.text();
  return t ? t : undefined;
}

export default defineSource((ctx) => {
  function genreTags(doc: Document): Tag[] {
    const tags: Tag[] = [];
    for (const a of doc.select("a[href*='/genre/']")) {
      const key = (a.attr("href").split("/genre/").pop() ?? "").replace(/^\/+|\/+$/g, "");
      if (key === "" || key.includes("/")) continue;
      const name = textOpt(a);
      if (name === undefined) continue;
      tags.push({ id: key, title: name });
    }
    return tags;
  }

  return {
    sortOrders: ["UPDATED", "NEWEST", "POPULARITY", "RATING", "ALPHABETICAL"],
    filterCapabilities: { isSearchSupported: true },
    listPageSize: PAGE_SIZE,

    async getList(offset, order, filter) {
      const page = Math.floor(offset / PAGE_SIZE) + 1;
      const domain = ctx.domain();
      const paged = page > 1 ? `page/${page}/` : "";
      const sort =
        order === "NEWEST"
          ? "new"
          : order === "POPULARITY"
            ? "daily_top"
            : order === "RATING"
              ? "rating"
              : order === "ALPHABETICAL"
                ? "alphabet"
                : "release";
      const query = queryText(filter);
      const tag = filter.tags[0];
      const url =
        query !== undefined
          ? `https://${domain}/${paged}?s=${urlEncode(query)}`
          : tag !== undefined
            ? `https://${domain}/genre/${tag.id}/${paged}?sortby=${sort}`
            : `https://${domain}/manhwa/${paged}?sortby=${sort}`;
      const doc = await fetchDoc(url);
      const out: MangaInput[] = [];
      for (const item of doc.select("div.manga-item")) {
        const a = item.first("a[href*='/manhwa/']");
        if (!a) continue;
        const href = a.attr("href");
        if (href === "") continue;
        const img = item.first("img");
        // The card text is a hover overlay; the cover's alt is the clean title.
        const title = img?.attr("alt") || a.attr("title") || textOpt(item.first(".manga-item__title"));
        if (!title) continue;
        const tags: Tag[] = [];
        for (const span of item.select(".manga-item__genres span")) {
          const name = textOpt(span);
          if (name !== undefined) tags.push({ id: genreSlug(name), title: name });
        }
        const cover = img?.imageSrc();
        out.push({
          url: href,
          title,
          altTitle: textOpt(item.first(".alt-title")) ?? null,
          publicUrl: toAbsoluteUrl(href, domain),
          coverUrl: cover ? toAbsoluteUrl(cover, domain) : null,
          tags: uniqueBy(tags, (t) => t.id),
          author: textOpt(item.first(".author-artist")) ?? null,
        });
      }
      return out;
    },

    async getDetails(manga) {
      const doc = await fetchDoc(toAbsoluteUrl(manga.url, ctx.domain()));
      // Only the series' own list; the page also carries other series' update cards.
      const links = doc.select(".chapters-list a.chapter-item").reverse();
      const rows = uniqueBy(
        links.flatMap((a) => (a.attr("href") === "" ? [] : [{ a, href: a.attr("href") }])),
        (r) => r.href,
      );
      const chapters: ChapterInput[] = rows.map(({ a, href }, i) => {
        const date = textOpt(a.first(".chapter-item__date"));
        return {
          url: href,
          name: textOpt(a.first(".chapter-item__name")) ?? `Chapter ${i + 1}`,
          number: i + 1,
          uploadDate: date === undefined ? 0 : dates.parse("dd/MM/yyyy", date),
        };
      });
      const state = textOpt(doc.first(".manga-status__label"));

      return {
        url: manga.url,
        altTitle: textOpt(doc.first(".manga-titles .alt-title")) ?? manga.altTitle ?? null,
        coverUrl: doc.meta("og:image") ?? manga.coverUrl ?? null,
        tags: uniqueBy([...manga.tags, ...genreTags(doc)], (t) => t.id),
        state: state === undefined ? null : text.stateFromLabel(state),
        chapters,
        description: doc.meta("og:description"),
        title: manga.title,
      };
    },

    async getPages(chapter) {
      const url = toAbsoluteUrl(chapter.url, ctx.domain());
      const urls = readerPages(await http.getText(url));
      if (urls === null) throw errors.parse(`No chapterData for ${url}`);
      return urls.map((u) => ({ url: u }));
    },

    async getFilterOptions() {
      const doc = await fetchDoc(`https://${ctx.domain()}/genre-index/`);
      return { availableTags: uniqueBy(genreTags(doc), (t) => t.id) };
    },
  };
});
