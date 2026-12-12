import {
  defineSource,
  errors,
  html,
  http,
  signals,
  text,
  type ChapterInput,
  type Document,
  type Element,
  type MangaInput,
  type Tag,
} from "hondana";
import { noImages } from "../lib/chapters";
import { attrOpt, ownTextOpt, textOpt } from "../lib/dom";
import { cmpStr, parseF32, queryText, uniqueBy } from "../lib/text";
import { linkParts, toAbsoluteUrl, urlEncode } from "../lib/url";

/**
 * Manga-Doom: the old MangaReader layout. Its catalogue looks frozen since ~2022 and its dates
 * are fixed text, so they aren't read.
 */

const PAGE_SIZE = 24;

/**
 * List pages point covers at `/pictures/<id>/<file>`, which now 302s to a 400. The same files
 * are on the image CDN (Referer required) that detail and chapter pages use; its address is
 * read from the home page once, falling back to the one seen in Nov 2026.
 */
const FALLBACK_CDN = "https://9giiu0g54k8c.redirectto.cc/s16";
const CDN = /https:\/\/[a-z0-9]+\.redirectto\.cc\/s\d+/;

function coverOnCdn(url: string | null, cdn: string): string | null {
  if (url === null) return null;
  const at = url.indexOf("/pictures/");
  if (at < 0) return url;
  const file = url.slice(at + "/pictures/".length);
  if (file.startsWith("no-cover")) return null;
  return `${cdn}/manga/${file}`;
}

/** Stores paths, so a domain move keeps saved titles working. */
function pathOf(href: string): string {
  if (!href.startsWith("http")) return href;
  const p = linkParts(href)?.path;
  if (p === undefined) return href;
  return p === "" ? "/" : p;
}

export default defineSource((ctx) => {
  let cdnBase: string | null = null;

  /** A few covers exist only at their original `/pictures/` address, so a CDN miss falls back to it. */
  function announceOriginal(cdn: string): void {
    signals.imageFallback(`${cdn}/manga/`, [`https://${ctx.domain()}/pictures/`]);
  }

  async function imageCdn(): Promise<string> {
    if (cdnBase !== null) return cdnBase;
    let home = "";
    try {
      home = await http.getText(`https://${ctx.domain()}/`);
    } catch (_) {
      home = "";
    }
    // Only a CDN read from the page is kept: after a failed fetch the next call looks again.
    const found = CDN.exec(home)?.[0];
    if (found === undefined) {
      announceOriginal(FALLBACK_CDN);
      return FALLBACK_CDN;
    }
    announceOriginal(found);
    cdnBase = found;
    return found;
  }

  function mangaFrom(a: Element, img: Element | null, cdn: string, domain: string): MangaInput | null {
    const href = attrOpt(a, "href");
    if (href === undefined) return null;
    const path = pathOf(href);
    // The link text carries a stray rank number; the cover's alt is clean.
    const title = attrOpt(img, "alt") ?? ownTextOpt(a) ?? textOpt(a);
    if (title === undefined) return null;
    if (path === "" || path === "/") return null;
    return {
      url: path,
      title: title.trim(),
      publicUrl: toAbsoluteUrl(path, domain),
      coverUrl: coverOnCdn(img?.absUrl("src") ?? null, cdn),
    };
  }

  function parseRows(source: string, url: string, cdn: string): MangaInput[] {
    const doc = html.parse(source, url);
    const domain = ctx.domain();
    const items: MangaInput[] = [];
    for (const dt of doc.select("dt.manga-title")) {
      const a = dt.first("a");
      if (!a) continue;
      let row = dt.parent();
      while (row) {
        if (row.is(".row")) break;
        row = row.parent();
      }
      const m = mangaFrom(a, row?.first("div.col-md-4 img") ?? null, cdn, domain);
      if (m) items.push(m);
    }
    return uniqueBy(items, (m) => m.url);
  }

  return {
    sortOrders: ["POPULARITY", "UPDATED"],
    filterCapabilities: { isSearchSupported: true },
    listPageSize: PAGE_SIZE,

    async getList(offset, order, filter) {
      const cdn = await imageCdn();
      const page = Math.floor(offset / PAGE_SIZE) + 1;
      const domain = ctx.domain();
      const base = `https://${domain}`;

      const query = queryText(filter);
      if (query !== undefined) {
        const url = `${base}/advanced-search?term=${urlEncode(query)}&page=${page}`;
        return parseRows(await http.getText(url), url, cdn);
      }
      const tag = filter.tags[0];
      if (tag) {
        const url = `${base}/category/${tag.id}/${page}`;
        return parseRows(await http.getText(url), url, cdn);
      }
      if (order === "UPDATED") {
        const url = `${base}/latest-chapters/${page}`;
        const doc = html.parse(await http.getText(url), url);
        const items: MangaInput[] = [];
        for (const dl of doc.select("div.manga_updates dl")) {
          const a = dl.first("dt a");
          const m = a ? mangaFrom(a, dl.first("img"), cdn, domain) : null;
          if (m) items.push(m);
        }
        return uniqueBy(items, (m) => m.url);
      }
      const url = `${base}/popular-manga/${page}`;
      return parseRows(await http.getText(url), url, cdn);
    },

    async getDetails(manga) {
      const url = toAbsoluteUrl(manga.url, ctx.domain());
      const doc = html.parse(await http.getText(url), url);
      const info = doc.first("div.manga-info");

      const fields = new Map<string, Element>();
      let label: string | null = null;
      for (const node of info?.select("dl.dl-horizontal > *") ?? []) {
        if (node.tag === "dt") label = node.text().replace(/^[: ]+|[: ]+$/g, "").toLowerCase();
        else if (node.tag === "dd" && label !== null) fields.set(label, node);
      }
      const field = (key: string): string | null => {
        const t = textOpt(fields.get(key));
        return t === undefined || t === "-" ? null : t;
      };

      const tags: Tag[] = [];
      for (const a of fields.get("categories")?.select("a") ?? []) {
        const key = text.lastPathSegment(a.attr("href"));
        const title = textOpt(a);
        if (key !== "" && title !== undefined) tags.push({ id: key, title });
      }
      const paths = doc
        .select("ul.chapter-list li a")
        .map((a) => attrOpt(a, "href"))
        .filter((h): h is string => h !== undefined)
        .map(pathOf);
      const chapters: ChapterInput[] = uniqueBy(paths, (p) => p)
        .reverse()
        .map((path, index) => {
          const segment = text.lastPathSegment(path);
          return { url: path, name: `Chapter ${segment}`, number: parseF32(segment) ?? index + 1 };
        });

      const authors = [...new Set([field("author"), field("artist")].filter((x): x is string => x !== null))].sort(cmpStr);
      const out: MangaInput = {
        url: manga.url,
        title: textOpt(info?.first("h5.widget-heading")) ?? manga.title,
        tags: uniqueBy(tags, (t) => t.id),
        state: text.stateFromLabel(field("status") ?? ""),
        author: authors.length === 0 ? null : authors.join(", "),
        chapters,
        description: textOpt(info?.first("div.note")),
      };
      const alt = field("alternative name");
      if (alt !== null) out.altTitle = alt;
      const cover = info?.first("div.col-md-4 img")?.absUrl("src");
      if (cover) out.coverUrl = cover;
      return out;
    },

    async getPages(chapter) {
      const domain = ctx.domain();
      const url = toAbsoluteUrl(chapter.url, domain) + "/all-pages";
      const doc: Document = html.parse(await http.getText(url), url);
      const images = doc
        .select("img.img-responsive")
        .map((i) => i.absUrl("src"))
        .filter((u): u is string => u !== null);
      const pages = uniqueBy(images.filter((u) => u.includes("/chapters/")), (u) => u);
      // Older chapters still point at funmanga.com, which shut down (the domain is for sale).
      if (pages.length === 0 && images.some((u) => u.includes("funmanga.com/"))) {
        throw errors.pagesUnavailable(
          "Manga-Doom no longer has this chapter’s pages — they were hosted on funmanga.com, which has shut down. Other chapters may still work.",
        );
      }
      if (pages.length === 0) throw noImages(chapter.url, domain);
      return pages.map((u) => ({ url: u }));
    },

    async getFilterOptions() {
      const url = `https://${ctx.domain()}/all-genres`;
      const doc = html.parse(await http.getText(url), url);
      const seen = new Set<string>();
      const tags: Tag[] = [];
      for (const a of doc.select("a[href*=/category/]")) {
        const key = text.lastPathSegment(a.attr("href"));
        if (key === "" || seen.has(key)) continue;
        seen.add(key);
        const name = attrOpt(a, "title") ?? textOpt(a);
        if (name === undefined) continue;
        tags.push({ id: key, title: name });
      }
      tags.sort((a, b) => cmpStr(a.title, b.title));
      return { availableTags: tags };
    },
  };
});
