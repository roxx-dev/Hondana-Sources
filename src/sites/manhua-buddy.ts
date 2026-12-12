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
import { chaptersOldestFirst, noImages } from "../lib/chapters";
import { attrOpt, textOpt } from "../lib/dom";
import { cmpStr, parseF32, queryText, uniqueBy } from "../lib/text";
import { toAbsoluteUrl, urlEncode } from "../lib/url";

/** manhuabuddy.com (not ManhwaBuddy). Only main-list cards carry `.item-meta-bottom`; sidebar rankings don't. */

/** Lists differ in size (30/20); paging only needs the page number. */
const PAGE_SIZE = 20;
const CONTENT_TYPES: ContentType[] = ["MANHWA", "MANHUA", "MANGA", "COMICS"];

function typeSlug(t: ContentType | undefined): string | undefined {
  switch (t) {
    case "MANHWA": return "manhwa";
    case "MANHUA": return "manhua";
    case "MANGA": return "manga";
    case "COMICS": return "comics";
    default: return undefined;
  }
}

/** `/type/*` title links drop the slash ("…/manhwafoo"); the cover link is intact. */
function isBrokenHref(href: string): boolean {
  const i = href.indexOf("://");
  let path: string;
  if (i < 0) path = href;
  else {
    const rest = href.slice(i + 3);
    const slash = rest.indexOf("/");
    path = slash < 0 ? "" : rest.slice(slash + 1);
  }
  return !path.replace(/^\/+|\/+$/g, "").includes("/");
}

/** `desc.select("h2").remove()` then `text()`: the element's text without its `<h2>` headings. */
function textWithoutH2(innerHtml: string): string {
  const stripped = innerHtml.replace(/<h2\b[^>]*>[\s\S]*?<\/h2>/gi, "");
  return html.parse(`<div>${stripped}</div>`, "").root.text();
}

/** Drops the boilerplate "A brief description of the manga X:" lead-in. */
function cleanDescription(raw: string): string | null {
  let t = raw.trim();
  if (t.startsWith("A brief description")) {
    const colon = t.indexOf(":");
    if (colon >= 0) t = t.slice(colon + 1).trim();
  }
  return t === "" ? null : t;
}

export default defineSource((ctx) => {
  function listUrl(page: number, order: SortOrder, filter: ListFilter): string {
    const base = `https://${ctx.domain()}`;
    const query = queryText(filter);
    const tag = filter.tags[0];
    const type = typeSlug(filter.contentTypes[0]);
    if (query !== undefined) return `${base}/search?s=${urlEncode(query)}&page=${page}`;
    if (tag) return `${base}/genre/${tag.id}?page=${page}`;
    if (filter.states.includes("FINISHED")) return `${base}/completed-manhwa?page=${page}`;
    if (order === "POPULARITY") {
      // Views rankings exist per type only; the catalogue is mostly manhwa.
      return `${base}/top-${type ?? "manhwa"}?page=${page}`;
    }
    if (type !== undefined) return `${base}/type/${type}?page=${page}`;
    if (order === "NEWEST") return `${base}/new-manga?page=${page}`;
    return `${base}/?page=${page}`;
  }

  function parseList(source: string, base: string): MangaInput[] {
    const doc = html.parse(source, base);
    const seen = new Set<string>();
    const out: MangaInput[] = [];
    for (const li of doc.select("div.main-content div.list_wrap li:has(div.item-meta-bottom)")) {
      const titleLink = li.first("h3.title a");
      const a = (titleLink && !isBrokenHref(titleLink.attr("href")) ? titleLink : null) ?? li.first(".manga-cover a");
      if (!a) continue;
      const href = attrOpt(a, "href");
      if (href === undefined) continue;
      if (seen.has(href)) continue;
      seen.add(href);
      const title = titleLink ? titleLink.text() : a.text();
      if (title === "") continue;
      out.push({
        url: href,
        title,
        publicUrl: toAbsoluteUrl(href, ctx.domain()),
        coverUrl: li.first("img")?.imageSrc() ?? null,
      });
    }
    return out;
  }

  function parseDetails(doc: Document, manga: { url: string; title: string }): MangaInput {
    const line = (label: string) =>
      doc.select("div.manga-info div.line").find((e) => e.text().startsWith(label))?.first("span.line-content") ?? null;

    const tags: Tag[] = [];
    for (const a of line("Genres")?.select("a[href*=/genre/]") ?? []) {
      const key = text.lastPathSegment(a.attr("href"));
      const name = a.text();
      if (key === "" || name === "") continue;
      tags.push({ id: key, title: name });
    }
    const authors = (line("Authors")?.select("a") ?? []).map((a) => textOpt(a)).filter((t): t is string => t !== undefined);
    const descEl = doc.first("div.desc");
    const description = descEl ? cleanDescription(textWithoutH2(descEl.innerHtml())) : null;

    const rows = doc.select("ul#chapter-list li.citem").flatMap((li) => {
      const a = li.first("a");
      const href = a ? attrOpt(a, "href")?.trim() : undefined;
      if (!a || !href) return [];
      return [{ url: href, name: a.text(), date: dates.parseChapterDate("MMMM d, yyyy", textOpt(li.first("span.time"))) }];
    });
    const chapters = chaptersOldestFirst(rows, "Chapter", (_, name) => text.chapterNumber(name));

    const out: MangaInput = {
      url: manga.url,
      title: textOpt(doc.first("div.main-head h1")) ?? manga.title,
      chapters,
      state: text.stateFromLabel(textOpt(line("Status")) ?? ""),
    };
    const alt = textOpt(doc.first("h2.alternative"));
    if (alt !== undefined) out.altTitle = alt;
    const rating = parseF32(textOpt(doc.first("span.avgrate")) ?? "");
    if (rating !== undefined) out.rating = Math.fround(rating / 5);
    const cover = doc.first("div.comic-thumb-detail img")?.imageSrc();
    if (cover) out.coverUrl = cover;
    if (tags.length > 0) out.tags = uniqueBy(tags, (t) => t.id);
    if (authors.length > 0) out.author = authors.join(", ");
    if (description !== null) out.description = description;
    return out;
  }

  return {
    sortOrders: ["UPDATED", "NEWEST", "POPULARITY"],
    filterCapabilities: {
      isSearchSupported: true,
      availableStates: ["FINISHED"],
      availableContentTypes: CONTENT_TYPES,
    },
    listPageSize: PAGE_SIZE,

    async getList(offset, order, filter) {
      const page = Math.floor(offset / PAGE_SIZE) + 1;
      const url = listUrl(page, order, filter);
      return parseList(await http.getText(url), url);
    },

    async getDetails(manga) {
      const url = toAbsoluteUrl(manga.url, ctx.domain());
      const doc = html.parse(await http.getText(url), url);
      return parseDetails(doc, manga);
    },

    async getPages(chapter) {
      const domain = ctx.domain();
      const url = toAbsoluteUrl(chapter.url, domain);
      const doc = html.parse(await http.getText(url), url);
      // Paths keep the title's spaces ("…/manga/Nine Peaks/chapter-174/0.jpg").
      const srcs = doc
        .select("img[src*=/images/manga/]")
        .map((i) => i.attr("src").trim().replace(/ /g, "%20"))
        .filter((s) => s !== "")
        .map((s) => toAbsoluteUrl(s, domain));
      if (srcs.length === 0) throw noImages(chapter.url, domain);
      return uniqueBy(srcs, (s) => s).map((u) => ({ url: u }));
    },

    async getFilterOptions() {
      const url = `https://${ctx.domain()}/genres`;
      const doc = html.parse(await http.getText(url), url);
      const seen = new Set<string>();
      const tags: Tag[] = [];
      for (const a of doc.select("ul.list-tags a[href*=/genre/]")) {
        const key = text.lastPathSegment(a.attr("href"));
        const name = textOpt(a.first(".tag-name")) ?? "";
        if (key === "" || name === "" || seen.has(key)) continue;
        seen.add(key);
        tags.push({ id: key, title: text.titleCase(name) });
      }
      tags.sort((a, b) => cmpStr(a.title, b.title));
      return { availableTags: tags, availableStates: ["FINISHED" as MangaState], availableContentTypes: CONTENT_TYPES };
    },
  };
});
