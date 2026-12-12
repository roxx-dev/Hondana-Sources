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
import { get, intOf, strOf } from "../lib/json";
import { requirePages } from "../lib/chapters";
import { attrOpt, textOpt } from "../lib/dom";
import { formatNumber, trimSpaces, uniqueBy } from "../lib/text";
import { toAbsoluteUrl, urlEncode } from "../lib/url";

/**
 * WebtoonClub. Chapters come from `/api/comics/<id>/chapters` (the page shows only 40) and pages
 * from the reader's flight data (the HTML renders only a few). `data-nsfw` covers mark adult titles.
 */

const PAGE_SIZE = 24;
const STATES: MangaState[] = ["ONGOING", "FINISHED", "PAUSED"];
const TYPES: ContentType[] = ["MANHWA", "MANGA", "MANHUA"];

const statusKey = (s: MangaState): string | undefined =>
  s === "ONGOING" ? "ongoing" : s === "FINISHED" ? "completed" : s === "PAUSED" ? "hiatus" : undefined;

const typeKey = (t: ContentType): string | undefined =>
  t === "MANHWA" ? "manhwa" : t === "MANGA" ? "manga" : t === "MANHUA" ? "manhua" : undefined;

/** `{"filename":"chapters/<comic>/<chapter>/001.webp",…,"sortOrder":1}` */
const PAGE_ENTRY = /"filename":"([^"]+)"[^{}]*?"sortOrder":(\d+)/g;
const COMIC_ID = /comicId\\?":(\d+)/;

/**
 * Page files by `sortOrder` from the reader's flight data; the first entry per order wins, as the
 * reader may also embed the next chapter's first page.
 */
function flightPages(source: string): string[] {
  const flight = source.split('\\"').join('"');
  const byOrder = new Map<number, string>();
  for (const m of flight.matchAll(PAGE_ENTRY)) {
    const order = Number(m[2]);
    if (!Number.isSafeInteger(order)) continue;
    if (!byOrder.has(order)) byOrder.set(order, m[1]!);
  }
  return [...byOrder.keys()].sort((a, b) => a - b).map((k) => byOrder.get(k)!);
}

/** The longest string; the first one on ties. */
function longest(texts: string[]): string | undefined {
  let best: string | undefined;
  for (const t of texts) {
    if (best === undefined || [...best].length < [...t].length) best = t;
  }
  return best;
}

export default defineSource((ctx) => {
  function listUrl(offset: number, order: SortOrder, filter: ListFilter): string {
    let url = `https://${ctx.domain()}`;
    const text0 = filter.query === undefined || filter.query === null ? "" : trimSpaces(filter.query);
    const tag = filter.tags[0];
    if (text0 !== "") {
      url += `/search?q=${urlEncode(text0)}&view=grid`;
      if (order === "NEWEST") url += "&sort=newest";
      else if (order === "POPULARITY") url += "&sort=popular";
    } else if (tag !== undefined && order === "NEWEST" && filter.states.length === 0) {
      // `/webtoons` ignores `sort=newest` once a genre is set; the genre page has "New".
      url += `/genre/${tag.id}?sort=new`;
      const t = filter.contentTypes.map(typeKey).find((x) => x !== undefined);
      if (t !== undefined) url += `&type=${t}`;
    } else {
      // Takes one genre, status and type together.
      const sort = order === "NEWEST" ? "newest" : order === "POPULARITY" ? "popular" : order === "RATING" ? "rating" : "latest";
      url += `/webtoons?sort=${sort}`;
      if (tag !== undefined) url += `&genre=${urlEncode(tag.id)}`;
      const status = filter.states.map(statusKey).find((x) => x !== undefined);
      if (status !== undefined) url += `&status=${status}`;
      const t = filter.contentTypes.map(typeKey).find((x) => x !== undefined);
      if (t !== undefined) url += `&type=${t}`;
    }
    return url + `${url.includes("?") ? "&" : "?"}page=${Math.floor(offset / PAGE_SIZE) + 1}`;
  }

  function parseList(source: string, base: string): MangaInput[] {
    const doc = html.parse(source, base);
    const domain = ctx.domain();
    // Cover links wrap the image or sit empty beside it (genre pages); text links have none.
    const items: MangaInput[] = [];
    for (const a of doc.select("a[href^=/webtoon/]")) {
      const href = attrOpt(a, "href");
      if (href === undefined) continue;
      if (href.split("/").filter((s) => s !== "").length !== 2) continue;
      const img = a.first("img") ?? (a.children().length === 0 ? (a.parent()?.first("img") ?? null) : null);
      if (img === null) continue;
      const title = trimSpaces(attrOpt(img, "alt") ?? a.attr("aria-label"));
      if (title === "") continue;
      const cover = img.imageSrc();
      items.push({
        url: href,
        title,
        publicUrl: toAbsoluteUrl(href, domain),
        isNsfw: img.hasAttr("data-nsfw"),
        coverUrl: cover === null ? null : toAbsoluteUrl(cover, domain),
      });
    }
    return uniqueBy(items, (m) => m.url);
  }

  function genreTags(doc: ReturnType<typeof html.parse>): Tag[] {
    const tags: Tag[] = [];
    for (const a of doc.select("a[href^=/genre/]")) {
      const key = text.lastPathSegment(a.attr("href"));
      // Index entries hold the name, a count and a blurb.
      const name = textOpt(a.first("span > span")) ?? textOpt(a);
      if (name === undefined || key === "") continue;
      tags.push({ id: key, title: name });
    }
    return tags;
  }

  async function chapters(comicId: string, mangaUrl: string): Promise<ChapterInput[]> {
    const domain = ctx.domain();
    const root = await http.getJson(`https://${domain}/api/comics/${comicId}/chapters`, {
      Referer: toAbsoluteUrl(mangaUrl, domain),
    });
    const list = get(root, "chapters");
    const rows = uniqueBy(Array.isArray(list) ? list : [], (r) => intOf(r, "id"));
    const out: ChapterInput[] = [];
    for (const row of rows) {
      const id = intOf(row, "id");
      const slug = strOf(row, "slug");
      if (id === undefined || slug === undefined || slug === "") continue;
      const numField = strOf(row, "chapterNumber");
      const parsed = numField !== undefined && /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(numField) ? Number(numField) : undefined;
      const rawNum = get(row, "chapterNumber");
      const number = Math.fround(parsed ?? (typeof rawNum === "number" ? rawNum : 0));
      const rawTitle = strOf(row, "title");
      const title = rawTitle === undefined ? "" : trimSpaces(rawTitle);
      const date = strOf(row, "date");
      out.push({
        id: `webtoonclub-${id}`,
        url: `${mangaUrl}/${slug}`,
        name: `Chapter ${formatNumber(number)}` + (title !== "" ? ` – ${title}` : ""),
        number,
        uploadDate: date === undefined ? 0 : dates.parseIsoStrict(date, true),
      });
    }
    out.sort((a, b) => ((a.number ?? 0) < (b.number ?? 0) ? -1 : (a.number ?? 0) > (b.number ?? 0) ? 1 : 0));
    return out;
  }

  return {
    // The site's A–Z link (`sort=title`) returns the default order.
    sortOrders: ["UPDATED", "NEWEST", "POPULARITY", "RATING"],
    filterCapabilities: { isSearchSupported: true, availableStates: STATES, availableContentTypes: TYPES },
    listPageSize: PAGE_SIZE,

    async getList(offset, order, filter) {
      const url = listUrl(offset, order, filter);
      return parseList(await http.getText(url), url);
    },

    async getDetails(manga) {
      const domain = ctx.domain();
      const source = await http.getText(toAbsoluteUrl(manga.url, domain));
      const doc = html.parse(source, `https://${domain}/`);
      const fields = new Map<string, string>();
      for (const row of doc.select("dl > div")) {
        const key = textOpt(row.first("dt"));
        const value = textOpt(row.first("dd"));
        if (key !== undefined && value !== undefined) fields.set(key.toLowerCase(), value);
      }
      // The synopsis is the longest paragraph outside the header.
      const paragraphs = doc
        .select("p")
        .filter((p) => (p.parent()?.tag ?? "") !== "header")
        .map((p) => p.text());
      const longestParagraph = longest(paragraphs);
      const description = longestParagraph !== undefined && [...longestParagraph].length > 60 ? longestParagraph : undefined;
      const cover = doc.first("img[data-cover]");
      const coverSrc = cover?.imageSrc();
      const status = fields.get("status");
      const details: MangaInput = {
        url: manga.url,
        title: textOpt(doc.first("h1")) ?? manga.title,
        altTitle: fields.get("original title") ?? manga.altTitle ?? null,
        isNsfw: cover === null ? manga.isNsfw : cover.hasAttr("data-nsfw"),
        coverUrl: (coverSrc === null || coverSrc === undefined ? undefined : toAbsoluteUrl(coverSrc, domain)) ?? manga.coverUrl ?? null,
        tags: uniqueBy(genreTags(doc), (t) => t.id),
        state: status === undefined ? null : text.stateFromLabel(status),
        author: fields.get("author") ?? null,
        description: description ?? manga.description ?? null,
      };

      const comicId = COMIC_ID.exec(source)?.[1];
      if (comicId === undefined) throw errors.parse(`WebtoonClub: no comic id on ${manga.publicUrl}`);
      details.chapters = await chapters(comicId, manga.url);
      return details;
    },

    async getPages(chapter) {
      const domain = ctx.domain();
      const source = await http.getText(toAbsoluteUrl(chapter.url, domain));
      let urls = flightPages(source).map((f) => `https://${domain}/uploads/${f}`);
      if (urls.length === 0) {
        const doc = html.parse(source, `https://${domain}/`);
        urls = doc
          .select("img[src*=/uploads/chapters/]")
          .map((i) => i.imageSrc())
          .filter((s): s is string => s !== null)
          .map((s) => toAbsoluteUrl(s, domain));
      }
      return requirePages(urls, chapter.url, domain);
    },

    async getFilterOptions() {
      const url = `https://${ctx.domain()}/genres`;
      const doc = html.parse(await http.getText(url), url);
      return {
        availableTags: uniqueBy(genreTags(doc), (t) => t.id),
        availableStates: STATES,
        availableContentTypes: TYPES,
      };
    },
  };
});
