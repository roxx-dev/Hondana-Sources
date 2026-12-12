import {
  type ChapterInput,
  type ContentType,
  dates,
  defineSource,
  errors,
  html,
  http,
  type ListFilter,
  type MangaInput,
  type MangaState,
  type SortOrder,
  type Tag,
  text,
} from "hondana";
import { get, strOf } from "../lib/json";
import { PAGE_FETCH_LIMIT, chunked, join2 } from "../lib/async";
import { requirePages } from "../lib/chapters";
import { textOpt } from "../lib/dom";
import { intOf } from "../lib/json";
import { trimSpaces, uniqueBy } from "../lib/text";
import { toAbsoluteUrl, urlEncode } from "../lib/url";

/** ManhuaTop: JSON routes that take the page's own path as `path=`; details come from the HTML page. */

const PAGE_SIZE = 24;
const CHAPTERS_PER_PAGE = 30;
const MAX_GENRES = 10;
const STATES: MangaState[] = ["ONGOING", "FINISHED", "PAUSED", "ABANDONED"];
const TYPES: ContentType[] = ["MANGA", "MANHWA", "MANHUA"];

const statusSlug = (s: MangaState): string | undefined =>
  s === "ONGOING" ? "on-going" : s === "FINISHED" ? "end" : s === "PAUSED" ? "on-hold" : s === "ABANDONED" ? "canceled" : undefined;

const typeName = (t: ContentType): string | undefined =>
  t === "MANGA" ? "Manga" : t === "MANHWA" ? "Manhwa" : t === "MANHUA" ? "Manhua" : undefined;

interface ChapterEntry {
  url: string;
  title: string;
  extra: string | undefined;
  date: number;
}

function listPath(offset: number, order: SortOrder, filter: ListFilter): string {
  const page = Math.floor(offset / PAGE_SIZE) + 1;
  const keyword = trimSpaces(filter.query ?? "");
  if ([...keyword].length === 1) throw errors.unsupported("Search needs at least 2 characters.");
  const query: string[] = [];
  let path: string;
  if (keyword === "") {
    path = page > 1 ? `/series/page/${page}/` : "/series/";
  } else {
    if (page > 1) query.push(`page=${page}`);
    path = `/search/${urlEncode(keyword)}/`;
  }
  if (order === "POPULARITY") query.push("sort=trending-week");
  else if (order === "NEWEST") query.push("sort=newest");
  else if (order === "ALPHABETICAL") query.push("sort=title");
  else if (order === "RATING") query.push("sort=rating");
  else if (order !== "RELEVANCE") query.push("sort=latest_update");
  const type = filter.contentTypes.map(typeName).find((t) => t !== undefined);
  if (type !== undefined) query.push(`manga_type=${type}`);
  const status = filter.states.map(statusSlug).find((s) => s !== undefined);
  if (status !== undefined) query.push(`status=${status}`);
  const genres = filter.tags.map((t) => t.id).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  genres.length = Math.min(genres.length, MAX_GENRES);
  if (genres.length > 0) query.push(`genre=${genres.join(",")}`);
  return query.length === 0 ? path : `${path}?${query.join("&")}`;
}

export default defineSource((ctx) => {
  function getJson(url: string): Promise<unknown> {
    return http.getJson(url, {
      Referer: `https://${ctx.domain()}/`,
      Accept: "application/json",
      "X-Requested-With": "XMLHttpRequest",
    });
  }

  function api(endpoint: string, path: string, resource?: string): Promise<unknown> {
    let url = `https://${ctx.domain()}/api/${endpoint}?`;
    if (resource !== undefined) url += `resource=${resource}&`;
    return getJson(`${url}path=${urlEncode(path)}`);
  }

  async function chapterPage(base: string, page: number): Promise<{ items: unknown[]; total: number }> {
    const root = await api("reader", `${base}?tab=chapters&chapter_page=${page}`, "chapters");
    const items = get(root, "items");
    return { items: Array.isArray(items) ? items : [], total: intOf(root, "total") ?? 0 };
  }

  /** Oldest first; rows without a `path` ("Reader link unavailable") and duplicates are dropped. */
  async function chapterEntries(mangaPath: string): Promise<ChapterEntry[]> {
    const base = mangaPath.endsWith("/") ? mangaPath : `${mangaPath}/`;
    const first = await chapterPage(base, 1);
    const items = [...first.items];
    const pages = Math.floor((first.total + CHAPTERS_PER_PAGE - 1) / CHAPTERS_PER_PAGE);
    if (pages > 1) {
      const fetches: (() => Promise<{ items: unknown[]; total: number }>)[] = [];
      for (let page = 2; page <= pages; page++) fetches.push(() => chapterPage(base, page));
      for (const batch of await chunked(fetches, PAGE_FETCH_LIMIT)) items.push(...batch.items);
    }
    const entries: ChapterEntry[] = [];
    for (const item of items) {
      if (typeof get(item, "path") !== "string") continue;
      const slug = strOf(item, "slug");
      if (slug === undefined || slug === "") continue;
      const rawTitle = strOf(item, "title");
      const title = rawTitle === undefined ? "" : text.decodeHtmlEntities(rawTitle);
      const rawExtra = strOf(item, "extra");
      const extra = rawExtra === undefined ? "" : trimSpaces(rawExtra);
      const date = strOf(item, "date");
      entries.push({
        url: `${base}${slug}/`,
        title: title !== "" ? title : slug,
        extra: extra !== "" ? extra : undefined,
        date: date === undefined ? 0 : dates.parseIsoStrict(date, false),
      });
    }
    return uniqueBy(entries, (e) => e.url).reverse();
  }

  return {
    sortOrders: ["POPULARITY", "UPDATED", "NEWEST", "ALPHABETICAL", "RATING"],
    filterCapabilities: {
      isSearchSupported: true,
      isSearchWithFiltersSupported: true,
      isMultipleTagsSupported: true,
      availableStates: STATES,
      availableContentTypes: TYPES,
    },
    listPageSize: PAGE_SIZE,

    async getList(offset, order, filter) {
      const path = listPath(offset, order, filter);
      const root = await api("discovery", path);
      const domain = ctx.domain();
      const items = get(root, "items");
      const out: MangaInput[] = [];
      for (const item of Array.isArray(items) ? items : []) {
        const url = strOf(item, "path");
        const rawTitle = strOf(item, "title");
        const title = rawTitle === undefined ? "" : text.decodeHtmlEntities(rawTitle);
        if (url === undefined || url === "" || title === "") continue;
        const status = strOf(item, "status");
        const thumbnail = strOf(item, "thumbnail");
        out.push({
          url,
          title,
          publicUrl: toAbsoluteUrl(url, domain),
          coverUrl: thumbnail === undefined ? null : toAbsoluteUrl(thumbnail, domain),
          state: STATES.find((s) => statusSlug(s) === status) ?? null,
        });
      }
      return out;
    },

    async getDetails(manga) {
      const domain = ctx.domain();
      const pageUrl = toAbsoluteUrl(manga.url, domain);
      const [source, entries] = await join2(http.getText(pageUrl), chapterEntries(manga.url));
      const doc = html.parse(source, pageUrl);

      const metadata = (name: string): string[] => {
        const out: string[] = [];
        for (const dt of doc.select(".metadata-list dt")) {
          if (trimSpaces(dt.text()) !== name) continue;
          for (const a of dt.nextSibling()?.select("a") ?? []) {
            const t = textOpt(a);
            if (t !== undefined && t !== "Updating") out.push(t);
          }
        }
        return out;
      };
      const tags: Tag[] = [];
      for (const a of doc.select(".genre-chips a, .tags-chips a")) {
        const name = textOpt(a);
        if (name === undefined) continue;
        const key = a.attr("href").split("/").reverse().find((s) => s !== "") ?? name.toLowerCase();
        tags.push({ id: key, title: name });
      }
      const authors = uniqueBy([...metadata("Author"), ...metadata("Artist")], (p) => p);
      const ratingText = textOpt(doc.first(".detail-stats .card-rating"));
      const ratingNumber = ratingText !== undefined && /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(ratingText) ? Number(ratingText) : undefined;
      const coverRaw = doc.first(".detail-cover img")?.imageSrc();
      const cover = coverRaw === null || coverRaw === undefined ? undefined : toAbsoluteUrl(coverRaw, domain);
      const status = textOpt(doc.first(".detail-stats .status-badge"));

      const chapters: ChapterInput[] = entries.map((entry, index) => ({
        url: entry.url,
        name: [entry.title, entry.extra].filter((s): s is string => s !== undefined).join(" – "),
        number: text.chapterNumber(entry.title) ?? index + 1,
        uploadDate: entry.date,
      }));
      return {
        url: manga.url,
        title: textOpt(doc.first("h1#manga-title")) ?? manga.title,
        altTitle: textOpt(doc.first("p.alternative-title")) ?? manga.altTitle ?? null,
        publicUrl: toAbsoluteUrl(manga.url, domain),
        rating: ratingNumber === undefined ? manga.rating : Math.fround(Math.fround(ratingNumber) / 5),
        coverUrl: manga.coverUrl ?? cover ?? null,
        tags: uniqueBy(tags, (t) => t.id),
        state: (status === undefined ? null : text.stateFromLabel(status)) ?? manga.state ?? null,
        author: authors.length === 0 ? null : authors.join(", "),
        description: textOpt(doc.first(".rich-content.synopsis")) ?? null,
        largeCoverUrl: cover ?? null,
        chapters,
      };
    },

    async getPages(chapter) {
      const urls: string[] = [];
      for (let page = 1; page <= 50; page++) {
        const path = page > 1 ? `${chapter.url}?content_page=${page}` : chapter.url;
        const root = await api("reader", path, "content");
        const images = get(root, "images");
        for (const i of Array.isArray(images) ? images : []) {
          const u = strOf(i, "url");
          if (u !== undefined) urls.push(u);
        }
        if (get(root, "hasMore") !== true) break;
      }
      const domain = ctx.domain();
      return requirePages(urls.map((u) => toAbsoluteUrl(u, domain)), chapter.url, domain);
    },

    async getFilterOptions() {
      const tags: Tag[] = [];
      for (let page = 1; page <= 20; page++) {
        const root = await getJson(`https://${ctx.domain()}/api/genres?page=${page}`);
        const terms = get(root, "terms");
        for (const term of Array.isArray(terms) ? terms : []) {
          // The site lists empty genres too.
          if ((intOf(term, "count") ?? 0) <= 0) continue;
          const rawId = get(term, "id");
          const idInt = intOf(term, "id");
          const id = typeof rawId === "string" ? rawId : idInt !== undefined ? String(idInt) : undefined;
          const name = strOf(term, "name");
          if (id === undefined || name === undefined) continue;
          tags.push({ id, title: text.decodeHtmlEntities(name) });
        }
        if (get(root, "hasMore") !== true) break;
      }
      const key = (t: Tag) => t.title.toLowerCase();
      tags.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
      return { availableTags: tags, availableStates: STATES, availableContentTypes: TYPES };
    },
  };
});
