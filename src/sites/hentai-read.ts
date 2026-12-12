import { defineSource, errors, text, type MangaInput, type SortOrder, type Tag } from "hondana";
import { strictBase64Decode } from "../lib/codec";
import { fetchDoc } from "../lib/dom";
import { parseJsonBytes } from "../lib/json";
import { queryText, uniqueBy } from "../lib/text";
import { toAbsoluteUrl, urlEncode } from "../lib/url";
import { get, isObject, strOf } from "../lib/json";

/**
 * hentairead.com: a custom WordPress theme. Each gallery is one chapter; its reader carries the page
 * list as base64 JSON in `window.m<id>`, with paths relative to the image host in `chapterExtraData`.
 * Page images need the site as referer (403 otherwise); the reader sends it.
 *
 * The Rust source gave the chapter the gallery's own id. Scripts can't set ids (the runtime hashes the
 * chapter URL), so the chapter's URL is the gallery's URL: the same hash. `getPages` then finds the
 * reader link on the gallery page itself; a stored reader URL (".../p/1/") is read directly.
 */
const PAGE_SIZE = 30;

const BASE_URL = /"baseUrl":"([^"]+)"/;
const PAYLOAD = /window\.\w+\s*=\s*'([A-Za-z0-9+/=]+)'/;
const READER_URL = /\/p\/\d+\/?(?:[?#].*)?$/;

/** The site's own `sortby` values; its default listing is the latest uploads. */
function sortSlug(order: SortOrder): string | undefined {
  switch (order) {
    case "POPULARITY":
      return "all_top";
    case "RATING":
      return "rating";
    case "ALPHABETICAL":
      return "alphabet";
    default:
      return undefined;
  }
}

/** The site strips base64's `=` padding; browsers decode it anyway, strict decoders don't. */
function padded(base64: string): string {
  const remainder = [...base64].length % 4;
  return remainder === 0 ? base64 : base64 + "=".repeat(4 - remainder);
}

/** Each page's image URL (its `src` on the reader's image host) from the reader's scripts. */
function readerData(scripts: string[]): string[] | null {
  let imageBase: string | undefined;
  let payload: string | undefined;
  for (const js of scripts) {
    if (imageBase === undefined) {
      const m = BASE_URL.exec(js);
      if (m?.[1] !== undefined) imageBase = m[1].split("\\/").join("/");
    }
    if (payload === undefined) {
      const m = PAYLOAD.exec(js);
      if (m?.[1] !== undefined) payload = m[1];
    }
  }
  if (imageBase === undefined || payload === undefined) return null;
  const bytes = strictBase64Decode(padded(payload));
  if (bytes === null) return null;
  const images = get(get(get(parseJsonBytes(bytes), "data"), "chapter"), "images");
  // Every entry must be an object.
  if (!Array.isArray(images) || !images.every(isObject)) return null;
  const root = imageBase.endsWith("/") ? imageBase : `${imageBase}/`;
  const out: string[] = [];
  for (const image of images) {
    const src = image["src"];
    if (typeof src !== "string") continue;
    out.push(src.startsWith("http") ? src : `${root}${src.replace(/^\/+|\/+$/g, "")}`);
  }
  return out;
}

export default defineSource((ctx) => {
  return {
    sortOrders: ["UPDATED", "POPULARITY", "RATING", "ALPHABETICAL"],
    filterCapabilities: { isSearchSupported: true },
    listPageSize: PAGE_SIZE,

    async getList(offset, order, filter) {
      const page = Math.floor(offset / PAGE_SIZE) + 1;
      const domain = ctx.domain();
      const pagePath = page > 1 ? `page/${page}/` : "";
      const query = queryText(filter);
      let url: string;
      if (query !== undefined) {
        url = `https://${domain}/${pagePath}?s=${urlEncode(query)}`;
      } else if (filter.tags[0] !== undefined) {
        url = `https://${domain}/tag/${filter.tags[0].id}/${pagePath}`;
      } else {
        const slug = sortSlug(order);
        url = `https://${domain}/hentai/${pagePath}` + (slug === undefined ? "" : `?sortby=${slug}`);
      }
      let doc;
      try {
        doc = await fetchDoc(url);
      } catch (e) {
        // Past the last page.
        if (errors.httpStatus(e) === 404 && page > 1) return [];
        throw e;
      }
      const out: MangaInput[] = [];
      for (const card of doc.select(".manga-item__wrapper")) {
        const link = card.first("a.manga-item__link");
        if (!link) continue;
        const href = link.attr("href");
        if (href === "") continue;
        const title = link.text();
        if (title === "") continue;
        const cover = card.first("img.manga-item__img-inner, img")?.imageSrc();
        out.push({
          url: href,
          title,
          publicUrl: toAbsoluteUrl(href, domain),
          isNsfw: true,
          coverUrl: cover ? toAbsoluteUrl(cover, domain) : null,
        });
      }
      return out;
    },

    async getDetails(manga) {
      const doc = await fetchDoc(toAbsoluteUrl(manga.url, ctx.domain()));
      // A link's first span is the name; the second is the site's count.
      const tags: Tag[] = [];
      for (const a of doc.select("a[href*=/tag/]")) {
        const key = text.lastPathSegment(a.attr("href"));
        const name = a.first("span")?.text() || a.text();
        if (name === "" || key === "") continue;
        tags.push({ id: key, title: text.titleCase(name) });
      }
      const author = doc.first("a[href*=/artist/]")?.first("span")?.text() || undefined;

      return {
        url: manga.url,
        title: doc.first("h1")?.text() || manga.title,
        isNsfw: true,
        coverUrl: doc.first("meta[property=og:image]")?.attr("content") || manga.coverUrl || null,
        tags: uniqueBy(tags, (t) => t.id),
        author: author ?? manga.author ?? null,
        // One chapter per gallery, named after the title; see the note on the chapter URL above.
        chapters: [{ url: manga.url, name: manga.title, number: 1 }],
      };
    },

    async getPages(chapter) {
      let url = toAbsoluteUrl(chapter.url, ctx.domain());
      if (!READER_URL.test(url)) {
        // The gallery page: the reader opens on page 1 of the gallery's language (".../english/p/1/").
        const gallery = await fetchDoc(url);
        const base = chapter.url.endsWith("/") ? chapter.url : `${chapter.url}/`;
        const reader = gallery.first("a[href*=/p/1/]")?.attr("href") || `${base}english/p/1/`;
        url = toAbsoluteUrl(reader, ctx.domain());
      }
      const doc = await fetchDoc(url);
      const scripts = doc.select("script:not([src])").map((s) => s.data());
      const images = readerData(scripts);
      if (images === null) throw errors.parse(`No reader data at ${url}`);
      return images.map((u) => ({ url: u }));
    },

    async getFilterOptions() {
      // The tag index lists every tag (a few hundred) with its count.
      const doc = await fetchDoc(`https://${ctx.domain()}/tag-index/`);
      const seen = new Set<string>();
      const tags: Tag[] = [];
      for (const a of doc.select("a[href*=/tag/]")) {
        const key = text.lastPathSegment(a.attr("href"));
        if (key === "") continue;
        const name = a.first("span")?.text();
        if (!name) continue;
        if (seen.has(key)) continue;
        seen.add(key);
        tags.push({ id: key, title: text.titleCase(name) });
      }
      return { availableTags: tags };
    },
  };
});
